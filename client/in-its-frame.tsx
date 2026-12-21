import { type ReactNode, useDeferredValue } from "react";

/**
 * a-click-draws-in-its-frame: a click's own frame draws `first` (cheap: a bare surface, never a stand-in header that would shift), and the
 * whole of `children` mounts in a transition right after (React's deferred value). Key it by what was picked, so each
 * pick draws its `first` again; a faster walk drops the frames it passed. The data is already local (invariant 180):
 * this only splits the render, so nothing waits on a read.
 */
export function InItsFrame({ first, children }: { first: ReactNode; children: () => ReactNode }) {
  const whole = useDeferredValue(true, false);
  return <>{whole ? children() : first}</>;
}
