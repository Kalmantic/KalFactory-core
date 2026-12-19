// Local studio invoke for the web preview. The desktop app uses IPC instead.
import { startStudioHttp } from "../packages/desktop/src/studio/http.ts";

startStudioHttp(7420);
process.stdout.write("Studio invoke is on http://127.0.0.1:7420/invoke\n");
