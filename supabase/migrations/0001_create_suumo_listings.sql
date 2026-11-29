-- brumby-collector: SUUMOから取得した中古一戸建て掲載情報。
-- このプロジェクト(brumby-poc)は別プロジェクトと共用のため、既存テーブルには触れず
-- このテーブルのみを追加する。PostGIS拡張は既にインストール済み。

create table public.suumo_listings (
  listing_id text primary key,
  listing_url text not null,
  city text not null,
  ward text not null default '',
  town text,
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
  is_active boolean not null default true,
  first_seen_on date not null,
  last_seen_on date not null
);

create index suumo_listings_location_gix on public.suumo_listings using gist (location);
create index suumo_listings_active_idx on public.suumo_listings (is_active);
create index suumo_listings_city_ward_idx on public.suumo_listings (city, ward);

alter table public.suumo_listings enable row level security;

create policy "suumo_listings_read" on public.suumo_listings
  for select
  using (true);
