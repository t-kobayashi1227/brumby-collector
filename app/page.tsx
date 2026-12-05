import { Dashboard } from './_components/Dashboard';

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-10">
      <header>
        <h1 className="text-2xl font-semibold">brumby-collector</h1>
        <p className="text-sm text-zinc-600">
          SUUMO（新潟県・中古一戸建て）の取得と、Supabaseへの取り込みを行います。取得結果を確認してから取り込んでください。
        </p>
      </header>
      <Dashboard />
    </main>
  );
}
