const BATCH_FRAMES = 2048;

registerProcessor(
  "ren-dictation-tap",
  class extends AudioWorkletProcessor {
    constructor() {
      super();
      this.batch = new Float32Array(BATCH_FRAMES);
      this.size = 0;
      this.port.onmessage = ({ data }) => {
        if (data.type !== "flush") return;
        if (this.size > 0) this.port.postMessage(this.batch.slice(0, this.size));
        this.size = 0;
        this.port.postMessage({ type: "flushed" });
      };
    }

    process([input]) {
      const channel = input[0];
      if (!channel) return true;
      this.batch.set(channel, this.size);
      this.size += channel.length;
      if (this.size >= this.batch.length) {
        this.port.postMessage(this.batch);
        this.size = 0;
      }
      return true;
    }
  },
);
