import type * as vscode from "vscode";
import type { Subscribable } from "../engine/contracts";

/** Anything that draws a service's state and can be disposed. */
interface UpdatableWidget<S> extends vscode.Disposable {
  update(state: S): void;
}

/** Subscribes a widget to a service's state stream. The widget and its
 * subscription go to `own` before the subscription's first render, so a
 * render that throws leaves nothing its caller cannot dispose. */
export function activateWidget<S>(
  service: Pick<Subscribable<S>, "subscribe" | "unsubscribe">,
  widget: UpdatableWidget<S>,
  own: (disposable: vscode.Disposable) => void
): void {
  own(widget);
  const listener = (state: S) => widget.update(state);
  own({ dispose: () => service.unsubscribe(listener) });
  service.subscribe(listener);
}
