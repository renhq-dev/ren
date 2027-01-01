import { Match, Switch } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { createLocalStartup } from "../../lib/setup/setupController";
import { SplashScreen } from "../shell/SplashScreen";
import { ManagedSetup } from "./ManagedSetup";
import { PairServer } from "./PairServer";
import { MacChoice, MacLocalSetup, MacRecovery, UpdateRequired } from "./SetupScreens";

export function LocalStartup() {
  const startup = createLocalStartup();
  return (
    <>
      <Switch>
        <Match when={startup.pairing()}>
          <PairServer onCancel={startup.cancelPairing} />
        </Match>
        <Match when={startup.showChoice()}>
          <MacChoice
            managed={startup.managedChoice()}
            onLocal={startup.chooseLocal}
            onRemote={startup.pair}
          />
        </Match>
        <Match when={startup.managed()}>
          {(current) => (
            <ManagedSetup
              screen={current()}
              onAction={() => void startup.manage(current().operation)}
              onSettings={() => void startup.manage(current().operation, true)}
              onDone={() => void startup.start()}
              onBack={startup.backFromManaged}
            />
          )}
        </Match>
        <Match when={startup.local()}>
          {(steps) => (
            <MacLocalSetup
              commands={steps().commands}
              busy={startup.busy()}
              retryFailed={steps().retryFailed && !startup.busy()}
              onBack={startup.backFromLocal}
              onRetry={() => void startup.start(true)}
            />
          )}
        </Match>
        <Match when={startup.updateRequired()}>
          <UpdateRequired onChangeHost={startup.pair} />
        </Match>
        <Match when={startup.failure()}>
          {(issue) => (
            <MacRecovery
              failure={issue()}
              busy={startup.busy()}
              onChange={startup.pair}
              onLocal={() => void startup.start(true)}
              onRetry={() => void startup.start(issue().kind === "local")}
            />
          )}
        </Match>
      </Switch>
      <SplashScreen
        phase={startup.phase()}
        error={startup.localError() ? t("platform.splash.unreachableTitle") : null}
        hint={startup.localError()?.hint ?? null}
        diagnostic={startup.localError()?.diagnostic ?? null}
        onRetry={() => void startup.start()}
        onExited={() => {}}
      />
    </>
  );
}
