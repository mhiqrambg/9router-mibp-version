import { handleChat } from "@/sse/handlers/chat.js";
import { initTranslators } from "open-sse/translator/index.js";

// Dashboard/CLI authentication is enforced by dashboardGuard for /api/models/*.
// This server-only option skips Combo Only, never API-key authentication or ACLs.
export async function POST(request) {
  await initTranslators();
  return handleChat(request, null, { dashboardModelTest: true });
}
