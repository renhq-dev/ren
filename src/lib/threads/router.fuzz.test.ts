import { expect, it } from "vitest";
import { runSeeded } from "../../test/prng";
import { buildThreadUrl, planHistorySync, readThreadRoute } from "./router";

it("round trips host-qualified routes without changing other parameters or history", () =>
  runSeeded("thread routes", 0x1e07, (rng) => {
    const token = () =>
      rng.pick([
        "%",
        "%ED%A0%80",
        "%xx",
        "&thread=x",
        "+",
        "#",
        "a:b",
        "🎛️",
        "__proto__",
        "constructor",
        "toString",
      ]);
    for (let i = 0; i < 200; i++) {
      const search = `?thread=${token()}&view=${token()}&thread=other&__proto__=${token()}`;
      const params = new URLSearchParams(search);
      const current = readThreadRoute(search, { renView: "draft" });
      expect(current.threadId).toBe(params.get("thread")?.trim() || null);
      const id = rng.bool() ? `${token()}:${token()}` : null;
      const url = new URL(
        buildThreadUrl({ pathname: "/ren", search, hash: "#log" }, id),
        "https://example.test",
      );
      expect(url.pathname + url.hash).toBe("/ren#log");
      expect(url.searchParams.getAll("thread")).toEqual(id ? [id] : []);
      params.delete("thread");
      const state = id ? null : { renView: "draft" };
      expect(readThreadRoute(url.search, state)).toEqual({ threadId: id, isDraft: !id });
      expect(planHistorySync(url, state, id, "push")).toBeNull();
      url.searchParams.delete("thread");
      expect([...url.searchParams]).toEqual([...params]);
    }
  }));
