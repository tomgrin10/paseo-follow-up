import { PaseoGateway, type Agent, type Daemon, type withDaemon } from "../../server/daemon";

export const cannedNow = "2026-12-20T09:00:00.000Z";
/** A gateway to one idle agent, "map", and one other that Paseo may or may not be able to name as a sender (`provenance`). */
export function gatewayWith(o: { provenance: boolean; sender: { id: string; title: string } }) {
  const agent = (id: string, title: string) => ({ id, title, workspaceId: "w1", labels: {}, status: "idle", pendingPermissions: [], activeTurn: null, archivedAt: null }) as unknown as Agent;
  const sends: { text: string; options: Record<string, unknown> }[] = [];
  const client = { fetchAgent: async (id: string) => ({ agent: agent(id, id === o.sender.id ? o.sender.title : "Harbour map") }), getLastServerInfoMessage: () => ({ features: o.provenance ? { agentMessageProvenance: true } : {} }),
    sendMessage: async (_id: string, text: string, options: Record<string, unknown>) => { sends.push({ text, options }); } } as unknown as Daemon;
  return { sends, gateway: new PaseoGateway((async work => work(client)) as typeof withDaemon, undefined, async () => false) };
}
