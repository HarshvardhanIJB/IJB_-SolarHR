import type { ReactNode } from 'react';

/** A whole-screen problem (error, unknown address): what happened in plain words and a way on. */
export function ProblemScreen({
  title,
  body,
  actions,
}: {
  title: string;
  body: string;
  actions: ReactNode;
}) {
  return (
    <section className="mx-auto flex w-full max-w-xl flex-col items-start gap-4">
      <h1 className="text-title-1">{title}</h1>
      <p className="text-headline font-normal text-text-2">{body}</p>
      <div className="flex flex-wrap gap-3">{actions}</div>
    </section>
  );
}
