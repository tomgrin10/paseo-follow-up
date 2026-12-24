import { useEffect, useState } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { answerImageRpc } from "../shared/contracts";
import type { ImageRef } from "../shared/images";
import { useRoutedRpc as useRpc } from "./fleet";
import { TextImage } from "./text-image";
import type { Colors } from "./theme";

type Of = { workspaceId?: string | null; agentId?: string | null };
// By image id, so a card drawn on several surfaces reads a picture once. The newest few: a picture is up to 5 MB.
const KEPT = 12;
const read = new Map<string, Promise<string | null>>();

/** One picture: the frame while it loads, then the thumbnail (it opens the viewer), or "Image" once it's no longer kept. */
function AnswerImage({ image, of, colors }: { image: ImageRef; of: Of; colors: Colors }) {
  const ask = useRpc(answerImageRpc);
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    let p = read.get(image.id);
    if (!p) {
      p = ask({ ...of, id: image.id, mimeType: image.mimeType }).then(r => `data:${r.mimeType};base64,${r.data}`, () => null);
      read.set(image.id, p);
      void p.then(u => { if (!u) read.delete(image.id); });
      for (const id of read.keys()) { if (read.size <= KEPT) break; read.delete(id); }
    }
    void p.then(u => { if (live) setUrl(u); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image.id]);
  if (url === undefined) return <View accessibilityLabel={image.name} style={{ width: 128, height: 96, borderRadius: 6, borderWidth: 1, borderColor: colors.border }} />;
  return <TextImage alt={image.name} src={url ?? ""} colors={colors} />;
}

/** The images a recorded answer was sent with (an-image-alone-is-enough), under its words. Nothing when it had none. */
export function AnswerImages({ images, of, colors, style }: { images: readonly ImageRef[] | undefined; of: Of; colors: Colors; style?: StyleProp<ViewStyle> }) {
  if (!images?.length) return null;
  return <View style={[{ flexDirection: "row", flexWrap: "wrap", gap: 8 }, style]}>{images.map(i => <AnswerImage key={i.id} image={i} of={of} colors={colors} />)}</View>;
}
