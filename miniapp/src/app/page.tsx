import { Header } from "@/components/layout/Header";

export default function Home() {
  return (
    <div className="flex min-h-dvh flex-col overflow-x-hidden">
      <Header />
      <main className="flex flex-1 flex-col items-center justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <p className="text-center text-2xl font-semibold tracking-tight text-[var(--ink)]">
          Вернатун · Афиша
        </p>
        <p className="mt-2 text-center text-[15px] text-[var(--ink-mute)]">
          Скоро здесь появятся события клуба
        </p>
      </main>
    </div>
  );
}
