import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js";
import Server from "@lucide/solid/icons/server";
import { t } from "../../lib/i18n/runtime";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { createDelayedPending } from "../../lib/pending";
import { createServerPairing } from "../../lib/setup/setupController";
import { Button } from "../ui/Button";
import { EditorialSplitCard, EditorialSteps } from "../ui/EditorialCard";
import forms from "../ui/FormControls.module.css";
import { SplashScreen } from "../shell/SplashScreen";
import { SetupScreen, UpdateRequired } from "./SetupScreens";
import styles from "./ServerSetup.module.css";

const beforeYouConnectSteps = () => [
  { title: t("platform.setup.stepHostTitle"), detail: t("platform.setup.stepHostDetail") },
  { title: t("platform.setup.stepDeviceTitle"), detail: t("platform.setup.stepDeviceDetail") },
];

const troubleshootingChecks = () => [
  { detail: t("platform.setup.checkTailscale") },
  { detail: t("platform.setup.checkRunning") },
  { detail: t("platform.setup.checkRemoteAccess") },
];

interface PairServerViewProps {
  as?: "h1" | "h3";
  errorId?: string;
  inputRef?: (el: HTMLInputElement | undefined) => void;
  address: string;
  error: string | null;
  busy: boolean;
  troubled: boolean;
  cancellable: boolean;
  onInput: (address: string) => void;
  onConnect: () => void;
  onCancel: () => void;
}

export function PairServerView(props: PairServerViewProps) {
  const inputId = createUniqueId();
  const fallbackErrorId = createUniqueId();
  const errorId = () => props.errorId ?? fallbackErrorId;
  const slow = createDelayedPending(() => props.busy);
  let errorEl: HTMLParagraphElement | undefined;
  const [errorOverflows, setErrorOverflows] = createSignal(false);
  createEffect(
    () => props.error,
    () => {
      setErrorOverflows(errorEl !== undefined && errorEl.scrollHeight > errorEl.clientHeight + 1);
    },
  );
  return (
    <EditorialSplitCard
      as={props.as ?? "h1"}
      class={styles.card}
      icon={<Server size={18} strokeWidth={1.85} aria-hidden="true" />}
      title={t("platform.setup.title")}
      detail={t("platform.setup.detail")}
      asideDanger={props.troubled}
      aside={
        <div class={styles.panels}>
          <div class={styles.panel} aria-hidden={props.troubled ? "true" : "false"}>
            <EditorialSteps
              title={t("platform.setup.beforeConnectTitle")}
              steps={beforeYouConnectSteps()}
            />
          </div>
          <div class={styles.panel} aria-hidden={props.troubled ? "false" : "true"}>
            <EditorialSteps
              title={t("platform.setup.checksTitle")}
              steps={troubleshootingChecks()}
            />
          </div>
        </div>
      }
    >
      <form
        class={styles.form}
        novalidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!props.busy) props.onConnect();
        }}
      >
        <label class={`${forms.label} ${styles.fieldLabel}`} for={inputId}>
          {t("platform.setup.addressLabel")}
        </label>
        <input
          ref={ownedRef((el) => {
            props.inputRef?.(el);
            return () => props.inputRef?.(undefined);
          })}
          id={inputId}
          class={forms.input}
          type="url"
          inputmode="url"
          autocomplete="url"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="go"
          placeholder={t("platform.setup.addressPlaceholder")}
          aria-invalid={props.error ? "true" : undefined}
          aria-describedby={errorId()}
          value={props.address}
          disabled={props.busy}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
        <div class={styles.actions}>
          <Show when={props.cancellable}>
            <Button
              variant="secondary"
              size="lg"
              class={styles.button}
              disabled={props.busy}
              onClick={() => props.onCancel()}
            >
              {t("common.actions.cancel")}
            </Button>
          </Show>
          <Button
            type="submit"
            variant="primary"
            size="lg"
            class={styles.button}
            disabled={props.busy}
            pending={slow()}
            aria-busy={props.busy ? "true" : undefined}
          >
            {t("platform.setup.connect")}
          </Button>
        </div>
        <p
          ref={[
            (el) => {
              errorEl = el;
            },
            scrollFadeRef(),
          ]}
          id={errorId()}
          class={styles.error}
          role="alert"
          tabindex={errorOverflows() ? 0 : undefined}
          data-selectable="true"
        >
          {props.error}
        </p>
      </form>
    </EditorialSplitCard>
  );
}

export function PairServer(props: { onCancel?: () => void }) {
  const cancel = createMemo(() => props.onCancel);
  let inputEl: HTMLInputElement | undefined;
  const focusInput = () => inputEl?.focus({ preventScroll: true });
  const pairing = createServerPairing(cancel, focusInput);
  return (
    <>
      <Show when={pairing.updateRequired()}>
        <UpdateRequired
          server={pairing.mac ? undefined : pairing.address()}
          onChangeHost={pairing.changeHost}
        />
      </Show>
      <Show when={pairing.showForm()}>
        <SetupScreen>
          <PairServerView
            errorId="server-setup-error"
            inputRef={(el) => (inputEl = el)}
            address={pairing.address()}
            error={pairing.error()}
            busy={pairing.busy()}
            troubled={pairing.troubled()}
            cancellable={pairing.cancellable}
            onInput={pairing.input}
            onConnect={pairing.submit}
            onCancel={pairing.cancel}
          />
        </SetupScreen>
      </Show>
      <Show when={!pairing.mac}>
        <SplashScreen phase={pairing.phase()} error={null} onRetry={() => {}} onExited={() => {}} />
      </Show>
    </>
  );
}
