import type { Scene } from "./index.mjs";
declare const scene: Omit<Scene, "file" | "review" | "traits"> & Partial<Pick<Scene, "review" | "traits">>;
export default scene;
