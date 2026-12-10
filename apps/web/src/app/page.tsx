/**
 * MediTrack landing page placeholder (Phase 1).
 * Full marketing content, screenshots, and store links land in Phase 3.
 * No auth, no admin, no clinical data on web in MVP.
 */
const FEATURES = [
  {
    title: 'Reminders that work offline',
    text: 'Dose reminders are scheduled on your device, so they fire even without a connection.',
  },
  {
    title: 'Home or device timezone',
    text: 'Travelling? Choose whether dose times follow your home timezone or the device you’re carrying.',
  },
  {
    title: 'Private by design',
    text: 'Your medication data belongs to your account only, protected by row-level security.',
  },
  {
    title: 'Simple history & adherence',
    text: 'Mark doses taken or skipped, then review your calendar and adherence at a glance.',
  },
];

export default function HomePage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-6">
      <header className="flex items-center justify-between py-6">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-brand-600 text-lg font-bold text-white">
            M
          </span>
          <span className="text-lg font-semibold tracking-tight text-ink-900">MediTrack</span>
        </div>
        <span className="rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700">
          Coming soon · Phase 1 preview
        </span>
      </header>

      <section className="py-16 text-center sm:py-24">
        <h1 className="mx-auto max-w-2xl text-4xl font-bold tracking-tight text-ink-900 sm:text-5xl">
          Never miss a dose that matters.
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-lg text-ink-600">
          MediTrack keeps your medication schedule organised, private, and on time — at home and
          while travelling.
        </p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <span className="cursor-not-allowed rounded-xl bg-brand-600 px-6 py-3 font-semibold text-white opacity-70">
            iOS app — coming soon
          </span>
          <span className="cursor-not-allowed rounded-xl border border-slate-300 px-6 py-3 font-semibold text-ink-900 opacity-70">
            Android app — coming soon
          </span>
        </div>
      </section>

      <section className="grid gap-4 pb-20 sm:grid-cols-2">
        {FEATURES.map((f) => (
          <article
            key={f.title}
            className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
          >
            <h2 className="text-base font-semibold text-ink-900">{f.title}</h2>
            <p className="mt-2 text-sm leading-6 text-ink-600">{f.text}</p>
          </article>
        ))}
      </section>

      <footer className="border-t border-slate-200 py-8 text-center text-sm text-ink-600">
        <p>
          MediTrack is a reminder tool for schedules you enter — it does not provide medical advice.
        </p>
        <p className="mt-2">© {new Date().getFullYear()} MediTrack</p>
      </footer>
    </main>
  );
}
