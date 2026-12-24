import { useCallback, useEffect, useRef, useState } from "react";
import { DraftSync, ownText, setOwnText } from "./reply-draft";
import { useComposer, useHostComposers, type UseComposers } from "./composers";
import { composerText } from "../shared/composer-text";
import { unsentWords } from "../shared/send-behavior";

/**
 * The reply box's words for `agentId` (a-reply-draft-is-kept): the agent's composer draft when Paseo can reach it, so
 * the box and the chat show one text, else this agent's own kept words. Null agent: plain local state.
 * `set` is what typing calls; `hold` is taken as a send starts and clears what went from the agent it went to, also when
 * the box has turned to another agent or closed by then. The box's own state is what it draws, so a keystroke is never lost to
 * a write coming back late (DraftSync).
 */
export function useDraftText(agentId: string | null, use: UseComposers | null = useHostComposers): { value: string; set: (text: string) => void; hold: (sent: string) => () => void; shared: boolean } {
  const composer = useComposer({ agentId: agentId ?? "" }, use);
  const composerRef = useRef(composer); composerRef.current = composer;
  const read = () => !agentId ? "" : composer ? composerText(composer) : ownText(agentId);
  const [held, setHeld] = useState(() => ({ agentId, value: read() }));
  const value = held.agentId === agentId ? held.value : read();
  const valueRef = useRef(value); valueRef.current = value;
  const sync = useRef<DraftSync | null>(null);
  sync.current ??= new DraftSync(text => composerRef.current?.setPrompt(text));
  // A new agent: a fresh sync, so its echoes never match another agent's words.
  useEffect(() => { sync.current = new DraftSync(text => composerRef.current?.setPrompt(text)); if (held.agentId !== agentId) setHeld({ agentId, value: read() }); }, [agentId]); // eslint-disable-line react-hooks/exhaustive-deps
  // The composer changed: take an edit made there; ignore our own writes coming back.
  const prompt = composer ? composerText(composer) : undefined;
  useEffect(() => {
    if (prompt === undefined || !agentId) return;
    const next = sync.current!.incoming(prompt, valueRef.current);
    if (next === null) return;
    setOwnText(agentId, next);
    setHeld({ agentId, value: next });
  }, [prompt, agentId]);
  const set = useCallback((text: string) => {
    setHeld({ agentId, value: text });
    if (!agentId) return;
    setOwnText(agentId, text);
    if (composerRef.current) sync.current!.local(text);
  }, [agentId]);
  const shown = useRef<string | null>(agentId); shown.current = agentId;
  useEffect(() => { shown.current = agentId; return () => { shown.current = null; }; }, [agentId]);
  const hold = useCallback((sent: string) => {
    const box = composerRef.current;
    return () => {
      if (!agentId || shown.current === agentId) { set(unsentWords(valueRef.current, sent)); return; }
      // Its own kept words are current to the moment the box left it; the composer handle may be an older read.
      const now = ownText(agentId), left = unsentWords(now, sent);
      setOwnText(agentId, left);
      if (box && left !== now) box.setPrompt(left);
    };
  }, [agentId, set]);
  return { value, set, hold, shared: !!composer };
}
