-- brumby-collector: 「取得のたびの記録（snapshots）」と「現在の状態（listings）」の2本立てに作り直す。
-- このプロジェクト(brumby-poc)は別プロジェクトと共用のため、このツールのテーブルと関数だけを扱う。
-- 既存の suumo_listings のデータは引き継がない（設計書 2章）。PostGIS 拡張はインストール済み。

drop table if exists public.suumo_listings;

-- 取り込んだ回の記録（サイト共通）
create table public.scrape_runs (
  run_id text not null,
  site text not null check (site in ('suumo')),
  fetched_on date not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  status text not null check (status in ('completed', 'partial', 'aborted')),
  csv_rows integer not null,
  new_count integer not null,
  updated_count integer not null,
  ended_count integer not null,
  reappeared_count integer not null,
  imported_at timestamptz not null default now(),
  manifest jsonb not null,
  primary key (run_id, site)
);

create index scrape_runs_site_started_idx on public.scrape_runs (site, started_at desc);

-- 回ごと・エリアごとの結果（掲載終了の判定に使ったかどうかの根拠）
create table public.scrape_run_areas (
  run_id text not null,
  site text not null,
  area_key text not null,
  pages_fetched integer not null,
  stop_reason text not null,
  stop_detail text,
  fully_covered boolean not null,
  row_count integer not null,
  primary key (run_id, site, area_key),
  foreign key (run_id, site) references public.scrape_runs (run_id, site) on delete cascade
);

-- 取得のたびの全件記録（分析の元データ。追記のみ）
create table public.suumo_snapshots (
  run_id text not null,
  site text not null default 'suumo' check (site = 'suumo'),
  listing_id text not null,
  observed_on date not null,
  area_key text not null,
  listing_url text not null,
  city text not null,
  ward text not null default '',
  town text,
  chome text,
  address_raw text,
  price_man integer,
  land_area_m2 numeric,
  building_area_m2 numeric,
  layout text,
  layout_rooms integer,
  layout_type text,
  layout_storage integer,
  built_ym text,
  station_raw text,
  walk_minutes integer,
  lat double precision,
  lng double precision,
  geo_precision text,
  primary key (run_id, listing_id),
  foreign key (run_id, site) references public.scrape_runs (run_id, site) on delete cascade
);

create index suumo_snapshots_listing_observed_idx on public.suumo_snapshots (listing_id, observed_on);

-- 物件1件1行の現在の状態（別プロジェクトが主に読む）
create table public.suumo_listings (
  listing_id text primary key,
  listing_url text not null,
  area_key text not null,
  city text not null,
  ward text not null default '',
  town text,
  chome text,
  address_raw text,
  price_man integer,
  land_area_m2 numeric,
  building_area_m2 numeric,
  layout text,
  layout_rooms integer,
  layout_type text,
  layout_storage integer,
  built_ym text,
  station_raw text,
  walk_minutes integer,
  lat double precision,
  lng double precision,
  location geography(point, 4326) generated always as (
    case when lat is not null and lng is not null
      then st_setsrid(st_makepoint(lng, lat), 4326)::geography
    end
  ) stored,
  geo_precision text,
  first_seen_on date not null,
  last_seen_on date not null,
  last_run_id text not null,
  ended_on date,
  is_active boolean not null default true
);

create index suumo_listings_location_gix on public.suumo_listings using gist (location);
create index suumo_listings_active_idx on public.suumo_listings (is_active);
create index suumo_listings_city_ward_idx on public.suumo_listings (city, ward);
create index suumo_listings_area_key_idx on public.suumo_listings (area_key);

-- RLS: 読み取りは誰でも可、書き込みは service_role（RLS を通らない）のみ。ver1.0.0 と同じ方針。
alter table public.scrape_runs enable row level security;
alter table public.scrape_run_areas enable row level security;
alter table public.suumo_snapshots enable row level security;
alter table public.suumo_listings enable row level security;

create policy "scrape_runs_read" on public.scrape_runs for select using (true);
create policy "scrape_run_areas_read" on public.scrape_run_areas for select using (true);
create policy "suumo_snapshots_read" on public.suumo_snapshots for select using (true);
create policy "suumo_listings_read" on public.suumo_listings for select using (true);

-- 取り込み計画を1トランザクションで反映する。
-- 計画（新規・更新・掲載終了の対象）は TypeScript 側で作り、ここでは前提の再確認と書き込みだけを行う。
create or replace function public.apply_suumo_import(payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_run jsonb := payload -> 'run';
  v_run_id text := v_run ->> 'run_id';
  v_started_at timestamptz := (v_run ->> 'started_at')::timestamptz;
  v_fetched_on date := (v_run ->> 'fetched_on')::date;
  v_expected text := payload ->> 'expected_latest_run_id';
  v_latest_run_id text;
  v_latest_started_at timestamptz;
  v_ended_expected integer := coalesce(jsonb_array_length(payload -> 'ended_listing_ids'), 0);
  v_ended integer;
begin
  -- 取り込みどうしを直列にする（UI の二度押しや、コマンドとの同時実行に備える）。
  perform pg_advisory_xact_lock(hashtext('apply_suumo_import'));

  if exists (select 1 from scrape_runs where site = 'suumo' and run_id = v_run_id) then
    raise exception 'この回はすでに取り込まれています（run_id: %）', v_run_id;
  end if;

  select run_id, started_at into v_latest_run_id, v_latest_started_at
  from scrape_runs
  where site = 'suumo'
  order by started_at desc
  limit 1;

  -- 計画を作った時点から、DB の状態（最新の回）が変わっていないことを確かめる。
  if coalesce(v_latest_run_id, '') <> coalesce(v_expected, '') then
    raise exception '計画の作成後に別の回が取り込まれました（想定: %, 実際: %）', v_expected, v_latest_run_id;
  end if;

  if v_latest_started_at is not null and v_latest_started_at >= v_started_at then
    raise exception '取り込み済みの最新の回（%）より古い回は取り込めません（run_id: %）', v_latest_run_id, v_run_id;
  end if;

  insert into scrape_runs (
    run_id, site, fetched_on, started_at, finished_at, status, csv_rows,
    new_count, updated_count, ended_count, reappeared_count, manifest
  )
  select
    r.run_id, 'suumo', r.fetched_on, r.started_at, r.finished_at, r.status, r.csv_rows,
    r.new_count, r.updated_count, r.ended_count, r.reappeared_count, payload -> 'manifest'
  from jsonb_populate_record(null::scrape_runs, v_run) as r;

  insert into scrape_run_areas (
    run_id, site, area_key, pages_fetched, stop_reason, stop_detail, fully_covered, row_count
  )
  select v_run_id, 'suumo', a.area_key, a.pages_fetched, a.stop_reason, a.stop_detail, a.fully_covered, a.row_count
  from jsonb_populate_recordset(null::scrape_run_areas, payload -> 'areas') as a;

  insert into suumo_snapshots (
    run_id, site, listing_id, observed_on, area_key, listing_url, city, ward, town, chome,
    address_raw, price_man, land_area_m2, building_area_m2, layout, layout_rooms, layout_type,
    layout_storage, built_ym, station_raw, walk_minutes, lat, lng, geo_precision
  )
  select
    v_run_id, 'suumo', s.listing_id, s.observed_on, s.area_key, s.listing_url, s.city, s.ward, s.town, s.chome,
    s.address_raw, s.price_man, s.land_area_m2, s.building_area_m2, s.layout, s.layout_rooms, s.layout_type,
    s.layout_storage, s.built_ym, s.station_raw, s.walk_minutes, s.lat, s.lng, s.geo_precision
  from jsonb_populate_recordset(null::suumo_snapshots, payload -> 'snapshots') as s;

  -- 既存の物件は first_seen_on を変えずに最新の値で上書きし、掲載中に戻す（再掲載を含む）。
  insert into suumo_listings (
    listing_id, listing_url, area_key, city, ward, town, chome, address_raw, price_man,
    land_area_m2, building_area_m2, layout, layout_rooms, layout_type, layout_storage,
    built_ym, station_raw, walk_minutes, lat, lng, geo_precision,
    first_seen_on, last_seen_on, last_run_id, ended_on, is_active
  )
  select
    l.listing_id, l.listing_url, l.area_key, l.city, l.ward, l.town, l.chome, l.address_raw, l.price_man,
    l.land_area_m2, l.building_area_m2, l.layout, l.layout_rooms, l.layout_type, l.layout_storage,
    l.built_ym, l.station_raw, l.walk_minutes, l.lat, l.lng, l.geo_precision,
    l.first_seen_on, l.last_seen_on, l.last_run_id, null, true
  from jsonb_populate_recordset(null::suumo_listings, payload -> 'listings') as l
  on conflict (listing_id) do update set
    listing_url = excluded.listing_url,
    area_key = excluded.area_key,
    city = excluded.city,
    ward = excluded.ward,
    town = excluded.town,
    chome = excluded.chome,
    address_raw = excluded.address_raw,
    price_man = excluded.price_man,
    land_area_m2 = excluded.land_area_m2,
    building_area_m2 = excluded.building_area_m2,
    layout = excluded.layout,
    layout_rooms = excluded.layout_rooms,
    layout_type = excluded.layout_type,
    layout_storage = excluded.layout_storage,
    built_ym = excluded.built_ym,
    station_raw = excluded.station_raw,
    walk_minutes = excluded.walk_minutes,
    lat = excluded.lat,
    lng = excluded.lng,
    geo_precision = excluded.geo_precision,
    last_seen_on = excluded.last_seen_on,
    last_run_id = excluded.last_run_id,
    ended_on = null,
    is_active = true;

  update suumo_listings
  set is_active = false, ended_on = v_fetched_on
  where is_active
    and listing_id in (select jsonb_array_elements_text(payload -> 'ended_listing_ids'));
  get diagnostics v_ended = row_count;

  if v_ended <> v_ended_expected then
    raise exception '掲載終了にする件数が計画と一致しません（計画: %, 実際: %）', v_ended_expected, v_ended;
  end if;

  return jsonb_build_object('run_id', v_run_id, 'ended', v_ended);
end;
$$;

revoke all on function public.apply_suumo_import(jsonb) from public, anon, authenticated;
grant execute on function public.apply_suumo_import(jsonb) to service_role;
