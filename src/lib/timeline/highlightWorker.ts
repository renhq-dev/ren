import { createHighlightWorkerHandler } from "./highlightWorkerRuntime";

const handleMessage = createHighlightWorkerHandler((response, transfer) => {
  if (transfer.length > 0) self.postMessage(response, { transfer });
  else self.postMessage(response);
});

self.addEventListener("message", (event: MessageEvent<unknown>) => {
  void handleMessage(event.data);
});
