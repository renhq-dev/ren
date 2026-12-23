import type { StoredSchedule } from "../schedule/types.js";

export interface ScheduleRunStart {
  schedule: StoredSchedule;
  runId: string;
}
