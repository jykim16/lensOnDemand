import type { Widget, WidgetType } from '../schema.js';
import { childComponent } from './child.js';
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

/**
 * The component on screen now. A widget with a child open draws prose instead of its
 * rows (widget-types.md §4.4), and it is the same answer for the body, the state
 * indicator and the page gutter, so nothing can describe a page the wearer is not on.
 */
export function componentFor(w: Widget): Component {
  if (w.child) return childComponent;
  return COMPONENTS[w.type] ?? textComponent;
}

/** The state a component is handed: the widget, the clock it runs on, and the page's transient options. */
export function view(w: Widget, now = Date.now(), clockOffsetMs = 0, opts: PageOptions = {}): ViewState {
  return { widget: w, now, clockOffsetMs, opts };
}
