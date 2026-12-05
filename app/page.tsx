import { SiteTabs } from './_components/SiteTabs';

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-10">
      <header>
        <h1 className="text-2xl font-semibold">brumby-collector</h1>
        <p className="text-sm text-zinc-600">
          不動産ポータルサイトの掲載情報を取得し、内容を確認してからSupabaseへ取り込みます。
        </p>
      </header>
      <SiteTabs />
    </main>
  );
}
