import type { Widget, WidgetType } from '../schema.js';
import { listComponent } from './list.js';
import { readerComponent, textComponent } from './reader.js';
import { watchComponent } from './watch.js';
import type { Component, PageOptions, ViewState } from './regions.js';

/**
 * Which component draws which type, in one table. The page picks a component from
 * here and asks it to draw; nothing else switches over `widget.type`, so a type's
 * own opinions live in that type's module and nowhere else.
 */

const COMPONENTS: Record<WidgetType, Component> = {
  text: textComponent,
  reader: readerComponent,
  countdown: watchComponent,
  checklist: listComponent,
  list: listComponent,
  counter: listComponent,
};

export function componentFor(w: Widget): Component {
  return COMPONENTS[w.type] ?? textComponent;
}

/** The state a component is handed: the widget, the clock it runs on, and the page's transient options. */
export function view(w: Widget, now = Date.now(), clockOffsetMs = 0, opts: PageOptions = {}): ViewState {
  return { widget: w, now, clockOffsetMs, opts };
}
