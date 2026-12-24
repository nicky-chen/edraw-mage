import { sharedModule } from "@/lib/sharedModule";

export const chartRenderer = sharedModule(() => import("./renderChart"));
