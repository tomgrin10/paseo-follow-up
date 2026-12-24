// Pasted images, the one component and model for every field whose words reach an agent
// (every-agent-field-takes-images, docs/client.md#pasted-images): New's task and note, the Overseer's reply box, Home's
// search when it asks the Overseer, More context, a question's answer and note, the brief card's answer and note, and
// Catch up's fields (which reuse QuestionBody and MorePanel). Desktop web takes a paste into the field or a drop on it;
// each image shows as a small thumbnail with a remove ×. Past a cap it refuses up front with the reason (invariant 8),
// and a recipient that can't take images says so on the field before Send (follow.image-support). Phones: the plugin
// client has no image picker for plugin fields, so nothing is drawn there and no space is kept.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Image, Platform, View, type StyleProp, type ViewStyle } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { text, type Theme } from "./kit";
import { withAlpha } from "./theme";
import { imageSupportRpc } from "../shared/contracts";
import { ImageViewer, refocus, type ViewedImage } from "./image-viewer";
import { replyDraftKey, type ReplyImageTarget } from "../shared/item-reply";
import { base64Bytes, IMAGE_TYPES, imageRefusal, MAX_IMAGES, imageTargetKey, mb, wordsOrImages, type ImageLineKind, type ImageSupport, type ImageTarget, type ImageUpload } from "../shared/images";
import { unsentImages, updateUnsentImages } from "./unsent-images";
import { keptImages, loadImages, setImages as saveDraftImages } from "./reply-draft";
import { hoverTitle } from "./hover-title";
import { useText } from "./i18n";

export const IMAGES_ON = Platform.OS === "web";

/**
 * Whether this platform has a file picker for a plugin field: web (a browser, or Paseo's desktop app, whose Chromium
 * opens the system's file dialog for a file input). Paseo's own composer reaches the picker through Expo's image
 * picker, which on web is the same hidden `<input type="file">`, and through its desktop dialog bridge, which plugins
 * don't get. The phone app has no picker for plugin fields (`@getpaseo/plugin/client` has none), so no button.
 */
export const PICKER_ON = IMAGES_ON && typeof (globalThis as { document?: { createElement?: unknown } }).document?.createElement === "function";

/** Opens the system file picker for images; resolves with what was chosen, or nothing on cancel. */
export function pickImageFiles(): Promise<File[]> {
  return new Promise(resolve => {
    type Input = { type: string; accept: string; multiple: boolean; style: { display: string }; files: ArrayLike<File> | null; addEventListener(t: string, f: () => void): void; click(): void; remove(): void };
    const doc = (globalThis as unknown as { document: { createElement(t: string): Input; body: { appendChild(n: Input): void } } }).document;
    const input = doc.createElement("input");
    input.type = "file"; input.accept = IMAGE_TYPES.join(","); input.multiple = true; input.style.display = "none";
    let done = false;
    const finish = (files: File[]) => { if (done) return; done = true; input.remove(); resolve(files); };
    input.addEventListener("change", () => finish(Array.from(input.files ?? [])));
    input.addEventListener("cancel", () => finish([]));
    // A browser that fires neither (older WebKit, some desktop dialogs): the window gets focus back when the picker
    // closes; with no change soon after, it was cancelled, so the button never stays stuck.
    const win = globalThis as unknown as { addEventListener?(t: string, f: () => void, o?: { once: boolean }): void };
    win.addEventListener?.("focus", () => setTimeout(() => finish(Array.from(input.files ?? [])), 800), { once: true });
    doc.body.appendChild(input);
    input.click();
  });
}

export type AttachedImage = { id: string; name: string; mimeType: string; bytes: number; data: string; uri: string };
/** What a paste or drop hands the model: enough to refuse before reading, and how to read it. */
export type IncomingImage = { name: string; mimeType: string; bytes: number; read(): Promise<string> };

export type ImageAttachments = {
  images: AttachedImage[];
  /** The last refusal (a cap, a type), shown under the thumbnails until the next add or remove. */
  refusal: string | null;
  /** Set while images are attached and the recipient can't take them: the field shows it and Send is disabled. */
  blocked: string | null;
  /** An added image is still being read: Send waits for it (an-image-alone-is-enough). */
  reading: boolean;
  add(incoming: IncomingImage[]): Promise<void>;
  /** Shows a refusal on the field's line (Add image pressed at the cap), as a refused paste does. */
  refuse(why: string): void;
  remove(id: string): void;
  clear(): void;
  /** The RPC field: undefined with no images, so nothing changes for a send without them. */
  uploads(): ImageUpload[] | undefined;
  /** The recipient changed (New's agent pick): the support line is asked again for it. */
  target: ImageTarget | ReplyImageTarget | null;
};

/** One answer per recipient per client: asked when the first image is added, never on a timer. */
const supportCache = new Map<string, Promise<ImageSupport>>();
let seq = 0;

const attached = (u: ImageUpload): AttachedImage => ({ id: `img${++seq}`, name: u.name, mimeType: u.mimeType, bytes: base64Bytes(u.data), data: u.data, uri: `data:${u.mimeType};base64,${u.data}` });
const uploadsOf = (images: readonly AttachedImage[]): ImageUpload[] => images.map(i => ({ name: i.name, mimeType: i.mimeType as ImageUpload["mimeType"], data: i.data }));

/**
 * The field's model. `target`: who the words go to (an agent, a workspace's main agent, the Overseer, New's provider);
 * null leaves support unknown, which never blocks (the server still refuses an image it can't keep).
 * `keep`: the key a send under way keeps its images under (client/unsent-images.ts) until it is confirmed; a field
 * that mounts again under that key starts with them, so a failed send's images come back with its Retry.
 */
export function useImageAttachments({ target, keep, draft }: { target: ImageTarget | ReplyImageTarget | null; keep?: string;
  /** An agent whose reply draft keeps these images (client/reply-draft.ts): restored on mount, saved on every change. */
  draft?: string }): ImageAttachments {
  const initial = () => { const u = keep ? unsentImages(keep) : []; return (u.length ? u : draft ? keptImages(draft) ?? [] : []).map(attached); };
  const [images, setImages] = useState<AttachedImage[]>(initial);
  const keptKey = useRef(`${keep}|${draft}`);
  // Which filling of the field a read belongs to: one still under way when the field is cleared (Cancel) or turns to
  // another key is dropped when it ends, so its picture never lands in the next answer and never holds its Send.
  const filling = useRef(0);
  const [reads, setReads] = useState(0);
  const dropReads = () => { filling.current++; setReads(0); };
  useEffect(() => {
    if (keptKey.current === `${keep}|${draft}`) return;
    keptKey.current = `${keep}|${draft}`; dropReads(); setImages(initial());
  }, [keep, draft]); // eslint-disable-line react-hooks/exhaustive-deps
  // A draft not read this session yet comes from the device (IndexedDB) once; anything pasted meanwhile wins.
  const touched = useRef(false);
  useEffect(() => {
    if (!draft || keptImages(draft)) return;
    let live = true;
    void loadImages(draft).then(list => { if (live && !touched.current && list.length) setImages(list.map(attached)); });
    return () => { live = false; };
  }, [draft]);
  // A send still unconfirmed follows the field: an image removed here isn't sent by its Retry.
  useEffect(() => { if (keep) updateUnsentImages(keep, uploadsOf(images)); }, [keep, images]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    touched.current = true;
    if (draft) saveDraftImages(draft, uploadsOf(images));
  }, [draft, images]);
  const [refusal, setRefusal] = useState<string | null>(null);
  // Keyed by the target it answers, so a new pick (New's agent) never shows the last one's answer.
  const [support, setSupport] = useState<{ key: string; s: ImageSupport } | null>(null);
  const ask = useRpc(imageSupportRpc);
  const key = !target ? null : target.kind === "reply" ? replyDraftKey(target.about) : imageTargetKey(target);
  const current = useRef(images); current.current = images;
  useEffect(() => {
    if (!key || !target || !images.length) return;
    let live = true;
    // Who reads a Reply can change while its item waits (an agent archived), so its answer is never kept.
    let p = target.kind === "reply" ? undefined : supportCache.get(key);
    if (!p) { p = ask({ target }).catch(() => ({ ok: true, provider: null, reason: null })); if (target.kind !== "reply") supportCache.set(key, p); }
    void p.then(s => { if (live) setSupport({ key, s }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, images.length > 0]);
  const add = useCallback(async (incoming: IncomingImage[]) => {
    if (!incoming.length) return;
    const why = imageRefusal(current.current, incoming);
    if (why) { setRefusal(why); return; }
    setRefusal(null);
    const read: AttachedImage[] = [];
    const mine = filling.current;
    setReads(n => n + 1);
    try { for (const i of incoming) {
      try { const data = await i.read(); read.push({ id: `img${++seq}`, name: i.name, mimeType: i.mimeType, bytes: i.bytes, data, uri: `data:${i.mimeType};base64,${data}` }); }
      catch { if (mine === filling.current) setRefusal(`${i.name} couldn't be read.`); return; }
    } } finally { if (mine === filling.current) setReads(n => n - 1); }
    if (mine !== filling.current) return;
    // Checked again against what's there now (two pastes in a row).
    const again = imageRefusal(current.current, read);
    if (again) { setRefusal(again); return; }
    setImages(list => [...list, ...read]);
  }, []);
  const refuse = useCallback((why: string) => setRefusal(why), []);
  const remove = useCallback((id: string) => { setRefusal(null); setImages(list => list.filter(i => i.id !== id)); }, []);
  const clear = useCallback(() => { dropReads(); setRefusal(null); setImages([]); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = support && support.key === key ? support.s : null;
  const blocked = images.length && ready && !ready.ok ? ready.reason : null;
  return useMemo(() => ({
    images, refusal, blocked, reading: reads > 0, add, refuse, remove, clear, target,
    uploads: () => images.length ? uploadsOf(images) : undefined,
  }), [images, refusal, blocked, reads > 0, add, refuse, remove, clear, target]);
}

type SendModel = Pick<ImageAttachments, "images" | "blocked" | "reading">;
/**
 * The one rule for whether a field can send (an-image-alone-is-enough): words or an image, no image still being read,
 * and a recipient that takes them. Every field whose words reach an agent asks this, never its words alone.
 */
export const sendable = (words: string | null | undefined, img: SendModel | null | undefined) => !img?.blocked && !img?.reading && (!!words?.trim() || !!img?.images.length);
/** What that field sends: its words, else the plain line naming the attached images. */
export const wordsToSend = (words: string | null | undefined, img: Pick<ImageAttachments, "images"> | null | undefined, kind: ImageLineKind) => wordsOrImages(words, img?.images.length ?? 0, kind);
/** Taken as a send starts; called once it landed, it takes off what went. An image added meanwhile stays. */
export const sentImages = (img: Pick<ImageAttachments, "images" | "remove">) => { const ids = img.images.map(i => i.id); return () => { for (const id of ids) img.remove(id); }; };
/** Why a second question's image is refused on a card, whose images all go with one answer. */
export const ONE_ANSWER_IMAGES = "The image on this card goes with another answer. Send or remove that one first.";
/** Why a send pressed while an image is still being read did not go. */
export const STILL_READING = "The image is still being added. Send again in a moment.";

/** Image items of a paste's clipboardData or a drop's dataTransfer, as the model takes them. */
export function incomingFrom(data: { items?: ArrayLike<{ kind: string; type: string; getAsFile(): File | null }>; files?: ArrayLike<File> } | null | undefined): IncomingImage[] {
  if (!data) return [];
  const files: File[] = [];
  if (data.items?.length) for (const item of Array.from(data.items)) { if (item.kind === "file" && item.type.startsWith("image/")) { const f = item.getAsFile(); if (f) files.push(f); } }
  else if (data.files?.length) for (const f of Array.from(data.files)) if (f.type.startsWith("image/")) files.push(f);
  return files.map((f, i) => ({ name: f.name && f.name !== "image.png" ? f.name : `Pasted image${files.length > 1 ? ` ${i + 1}` : ""}`, mimeType: f.type, bytes: f.size, read: () => readBase64(f) }));
}
function readBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result ?? ""); resolve(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

type DomEl = { addEventListener(t: string, f: (e: never) => void): void; removeEventListener(t: string, f: (e: never) => void): void };
type DragEvt = { dataTransfer?: { types?: ArrayLike<string>; dropEffect?: string } & Parameters<typeof incomingFrom>[0]; preventDefault(): void; relatedTarget?: unknown; currentTarget?: { contains?(n: unknown): boolean } };
type PasteEvt = { clipboardData?: (Parameters<typeof incomingFrom>[0] & { getData?(t: string): string }) | null; preventDefault(): void };

/**
 * Web: a paste into anything inside `ref` (the field's wrapper; the field's own paste bubbles up to it) and a drop on
 * it add the images. A paste that is only images doesn't paste a file name as text. Returns whether a drag is over it.
 */
export function useImagePaste(ref: { current: unknown }, model: ImageAttachments): boolean {
  const [over, setOver] = useState(false);
  const add = model.add;
  useEffect(() => {
    if (!IMAGES_ON) return;
    const el = ref.current as DomEl | null;
    if (!el?.addEventListener) return;
    const hasFiles = (e: DragEvt) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const paste = (e: PasteEvt) => {
      const incoming = incomingFrom(e.clipboardData);
      if (!incoming.length) return;
      if (!e.clipboardData?.getData?.("text/plain")) e.preventDefault();
      void add(incoming);
    };
    const dragover = (e: DragEvt) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; setOver(true); };
    const dragleave = (e: DragEvt) => { if (e.currentTarget?.contains?.(e.relatedTarget)) return; setOver(false); };
    const drop = (e: DragEvt) => { if (!hasFiles(e)) return; e.preventDefault(); setOver(false); void add(incomingFrom(e.dataTransfer)); };
    el.addEventListener("paste", paste as never); el.addEventListener("dragover", dragover as never); el.addEventListener("dragleave", dragleave as never); el.addEventListener("drop", drop as never);
    return () => { el.removeEventListener("paste", paste as never); el.removeEventListener("dragover", dragover as never); el.removeEventListener("dragleave", dragleave as never); el.removeEventListener("drop", drop as never); };
  }, [ref, add]);
  return over;
}

/**
 * The field with its images: wraps the field (paste and drop land on it), then draws the thumbnails, the refusal and
 * the support line under it. Native: the field alone, nothing else and no space.
 */
export function ImageField({ model, theme, compact = false, children, style, row = true, attach = "below" }: { model: ImageAttachments; theme: Pick<Theme, "colors">; compact?: boolean; children: ReactNode; style?: StyleProp<ViewStyle>;
  /** False: takes pastes and drops only; another field of the same model draws the thumbnails (New's note on desktop). */
  row?: boolean;
  /**
   * Where its Add image button is: "below" draws it under the field and its thumbnails (its own quiet line);
   * "inline": the field draws `AttachImageButton` among its own controls (a reply box beside Send, a search or New's
   * task field at its end), so a one-line field stays one line.
   */
  attach?: "below" | "inline" }) {
  const ref = useRef<View>(null);
  const over = useImagePaste(ref, model);
  if (!IMAGES_ON) return <View style={style}>{children}</View>;
  const c = theme.colors;
  return <View ref={ref} style={[{ gap: 6 }, style]}>
    <View style={over ? { borderRadius: 8, outlineStyle: "dashed", outlineWidth: 2, outlineColor: c.accent, outlineOffset: 2 } as ViewStyle : undefined}>{children}</View>
    {row && <ImageAttachmentsRow model={model} theme={theme} compact={compact} />}
    {attach === "below" && PICKER_ON && <View style={{ flexDirection: "row" }}><AttachImageButton model={model} theme={theme} compact={compact} labelled /></View>}
  </View>;
}

/**
 * Add image: the system file picker for this field's images (Paseo's composer words it the same). Icon-only inside a
 * field's own controls; `labelled` under a field. At the cap it is disabled and says why (invariant 8). Nothing on a
 * platform without a picker.
 */
export function AttachImageButton({ model, theme, compact = false, labelled = false, label = "Add image" }: { model: ImageAttachments; theme: Pick<Theme, "colors">; compact?: boolean; labelled?: boolean;
  /** Its name where the field doesn't say who gets the image (Home's search: "Add image for the Overseer"). */
  label?: string }) {
  const [picking, setPicking] = useState(false);
  if (!PICKER_ON) return null;
  const c = theme.colors; const t = text(c, compact);
  const full = model.images.length >= MAX_IMAGES;
  const why = `${MAX_IMAGES} images is the most one message takes.`;
  // At the cap a press says why on the field's own line, as a refused paste does (invariant 8), never a dead button.
  const pick = async () => {
    if (picking) return;
    if (full) { model.refuse(why); return; }
    setPicking(true);
    try { const files = await pickImageFiles(); if (files.length) await model.add(incomingFrom({ files })); } finally { setPicking(false); }
  };
  // Idle it is a step stronger than a disabled Send beside it, so the two never read as twins.
  const idle = withAlpha(c.foreground, 0.62);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={full ? why : undefined} accessibilityState={{ busy: picking }} onPress={() => void pick()} hitSlop={labelled ? 6 : 2}
    {...({ title: full ? why : `${label} (or paste or drop one)` } as object)}
    style={(state) => { const { hovered, focused, pressed } = state as { hovered?: boolean; focused?: boolean; pressed?: boolean }; return {
      flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 6, opacity: full ? 0.5 : 1,
      ...(labelled ? { paddingVertical: compact ? 10 : 3, paddingHorizontal: 4, marginLeft: -4 } : { width: compact ? 44 : 28, height: compact ? 44 : 28, justifyContent: "center" }),
      backgroundColor: picking || (!full && (hovered || pressed)) ? c.surface2 : "transparent",
      ...(focused ? { outlineStyle: "solid", outlineWidth: 2, outlineColor: c.accent } : {}) } as ViewStyle; }}>
    {(state) => { const hot = picking || (!full && !!(state as { hovered?: boolean }).hovered); return <>
      <Icon name="ImagePlus" size={compact ? 18 : labelled ? 14 : 16} color={hot ? c.foreground : labelled ? c.foregroundMuted : idle} />
      {labelled && <Text style={[t.meta, { color: hot ? c.foreground : c.foregroundMuted }]}>{label}</Text>}
    </>; }}
  </Pressable>;
}

/**
 * The thumbnails with their ×, the refusal and the support line. Draws nothing when there is nothing to say. A click on
 * a thumbnail shows it larger in the release notes' viewer (image-viewer.tsx), so the right screenshot is checked
 * before Send.
 */
export function ImageAttachmentsRow({ model, theme, compact = false }: { model: ImageAttachments; theme: Pick<Theme, "colors">; compact?: boolean }) {
  const tr = useText();
  const [viewed, setViewed] = useState<{ image: ViewedImage; from: unknown } | null>(null);
  if (!IMAGES_ON) return null;
  const c = theme.colors; const t = text(c, compact);
  const { images, refusal, blocked } = model;
  if (!images.length && !refusal) return null;
  const view = (i: AttachedImage, from: unknown) => {
    const label = `${i.name}, ${mb(i.bytes)}`;
    Image.getSize(i.uri, (w, h) => setViewed({ image: { url: i.uri, label, width: w, aspect: w / Math.max(1, h) }, from }), () => setViewed({ image: { url: i.uri, label, width: null, aspect: 16 / 10 }, from }));
  };
  const size = compact ? 56 : 48;
  return <View style={{ gap: 6 }}>
    {!!images.length && <View role="list" aria-live="polite" accessibilityLabel={`${images.length} image${images.length === 1 ? "" : "s"} attached`} style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, paddingTop: 6, paddingRight: 6 }}>
      {images.map(i => <View key={i.id} role="listitem" style={{ width: size, height: size }}>
        <Pressable accessibilityRole="button" accessibilityLabel={`View ${i.name}, ${mb(i.bytes)}`} onPress={e => view(i, e?.currentTarget)} {...({ title: `${i.name} · ${mb(i.bytes)}` } as object)}>
          <Image source={{ uri: i.uri }} accessibilityIgnoresInvertColors resizeMode="cover"
            style={{ width: size, height: size, borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface2 }} />
        </Pressable>
        <Pressable {...hoverTitle(tr("common.remove", { name: i.name }))} accessibilityRole="button" accessibilityLabel={tr("common.remove", { name: i.name })} onPress={() => model.remove(i.id)} hitSlop={compact ? 10 : 6}
          style={(state) => { const { hovered, focused } = state as { hovered?: boolean; focused?: boolean }; return { position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center",
            backgroundColor: hovered || focused ? c.foreground : withAlpha(c.foreground, 0.85), borderWidth: 1, borderColor: c.surface0 }; }}>
          <Icon name="X" size={12} color={c.surface0} />
        </Pressable>
      </View>)}
    </View>}
    {/* A refusal adds nothing of what was pasted (the whole paste is refused), so it says so. */}
    {!!(refusal || blocked) && <Text accessibilityRole="alert" style={[t.meta, { color: blocked ? c.statusDanger : c.statusWarning }]}>{refusal ? `${refusal} Nothing was added.` : blocked}</Text>}
    {viewed && <ImageViewer image={viewed.image} onClose={() => { const from = viewed.from; setViewed(null); refocus(from); }} />}
  </View>;
}
