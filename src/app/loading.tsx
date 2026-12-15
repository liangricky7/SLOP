/** Shown the moment a page starts loading, so a click never looks ignored. */
export default function Loading() {
  return (
    <div role="status" className="flex items-center gap-2 px-8 py-7 text-muted">
      <span aria-hidden className="size-2 animate-pulse rounded-full bg-tiger" />
      Loading…
    </div>
  );
}
