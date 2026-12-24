import { Show } from "solid-js";
import KeyRound from "lucide-solid/icons/key-round";
import { Pill } from "../ui/Pill";

interface ApiKeyTagProps {
  active?: boolean;
  muted?: boolean;
  class?: string;
}

export function ApiKeyTag(props: ApiKeyTagProps) {
  const active = () => props.active ?? true;
  const tone = () => (props.muted || !active() ? "muted" : "accent");

  return (
    <Pill size="xs" tone={tone()} class={props.class} data-api-key-tag="">
      <Show when={active()}>
        <KeyRound size={10} strokeWidth={2} aria-hidden="true" />
      </Show>
      {active() ? "On" : "Off"}
    </Pill>
  );
}
