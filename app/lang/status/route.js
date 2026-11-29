// Which website languages are offered (used by the static API demo page).
import { availableLangs } from "../../../lib/web/i18n.js";

export function GET() {
  return Response.json({ languages: availableLangs() }, { headers: { "Cache-Control": "no-store" } });
}
