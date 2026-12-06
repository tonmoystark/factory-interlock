import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { junctionStateMachine } from "@/lib/inngest/functions/junction-engine";
import { plcSimulatorWorker } from "@/lib/inngest/functions/plc-simulator";
import {
  manualExpiryWorker,
  starvationCheckWorker,
} from "@/lib/inngest/functions/timers";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    junctionStateMachine,
    plcSimulatorWorker,
    manualExpiryWorker,
    starvationCheckWorker,
  ],
});
