import type { Tr } from "./i18n";
import { english } from "./i18n";

/**
 * Paseo's workspace labels (invariant `an-item-row-never-shows-workspace-labels`). A label describes the whole
 * workspace: a plugin or the developer puts it there, and it stays while anything in the workspace matches, whichever
 * agent that is. Drawn inside an ask's or an update's line it reads as that item's state, so item rows (Needs you,
 * Updates) leave labels out and the workspace's own row and header show them, each with this tip on hover.
 *
 * Paseo's label catalog keeps only a name and a colour, so the tip says "Workspace label" and can't name who set it;
 * once Paseo records the setter, the tip should name it.
 */
export const workspaceLabelTip = (name: string, t: Tr = english): string => t("common.workspaceLabel.tip", { name });
