/**
 * The tile set the widget wall is drawn from — the one module to edit to add, drop or reword
 * a tile. Nothing here draws: the wall calls renderPage() for a widget and homePage() for the
 * library, so what it shows is what the lens itself draws at 576x288.
 *
 * A tile is a caption plus the data the renderer is handed. Every caption is a fresh drafter
 * run: one requestWidget call per sentence on gpt-5.6-luna, no plugin connections, through the
 * same path apps/backend/src/agent.ts uses, captured 2026-11-27 at `51d67bd`.
 * Each tile's comment says which sentence was run and whether that sentence is also a case
 * in apps/backend/test/agent-intent.test.ts — a fresh run of the case's sentence, never a
 * copy of the test's fixture, because those two stopped being the same thing the first time
 * the drafter changed.
 *
 * Provenance, per widget (`provenance`):
 *
 *   agent       exactly what the drafter returned for the caption (AGENT_WIDGETS below).
 *   agent+data  the drafter's shape with values filled in for a still: a score, a rating, a
 *               remaining time, a card turned over. Shape, domains, formats and bindings are
 *               the model's; only state changed.
 *   fixture     not a widget at all (home is the saved library).
 *
 * The retired counter type appears nowhere: the schema still accepts it for widgets already
 * stored, but no tile shows a shape the drafter no longer authors.
 *
 * A fixture that stops being a legal widget fails the test suite rather than a page:
 * scripts/site-wall/wall.test.ts parses every tile's widget through WidgetSchema and
 * withDefaults(), so the schema is the gate and this module needs no runtime check of its own.
 *
 * Regenerate it with `pnpm wall:recapture` (spends real tokens, needs OPENAI_API_KEY) and
 * then `pnpm site:wall`.
 */
import type { HomeState, Widget } from '@lod/widget-spec';

/**
 * The raw capture: what requestWidget returned on 2026-11-27 at `51d67bd`,
 * frozen. Only the `id` field was rewritten; everything else is the model's. A tile that
 * changes a value does it in TILES below, so the shapes here stay exactly as the drafter
 * authored them.
 */
export const AGENT_WIDGETS = {
  countdown: {
    "id": "ww-countdown",
    "type": "countdown",
    "title": "ten minute timer",
    "countdown": {
      "endsAt": "2026-11-27T17:42:56.228Z",
      "durationSec": 600
    },
    "bindings": {
      "press": {
        "op": "timer.pause"
      },
      "swipeUp": {
        "op": "timer.add",
        "seconds": 60
      },
      "swipeDown": {
        "op": "timer.add",
        "seconds": -60
      }
    },
    "sidebar": {
      "rows": [
        {
          "label": "1 min",
          "action": {
            "op": "timer.set",
            "seconds": 60
          }
        },
        {
          "label": "5 min",
          "action": {
            "op": "timer.set",
            "seconds": 300
          }
        },
        {
          "label": "10 min",
          "action": {
            "op": "timer.set",
            "seconds": 600
          }
        },
        {
          "label": "+1 min",
          "action": {
            "op": "timer.add",
            "seconds": 60
          }
        }
      ]
    },
    "start": {
      "countdown": {
        "endsAt": "2026-11-27T17:42:56.228Z",
        "durationSec": 600
      }
    }
  } as Widget,
  clock: {
    "id": "ww-clock",
    "type": "countdown",
    "title": "what time is it",
    "countdown": {
      "mode": "clock"
    },
    "bindings": {},
    "start": {
      "countdown": {
        "mode": "clock"
      }
    }
  } as Widget,
  stopwatch: {
    "id": "ww-stopwatch",
    "type": "countdown",
    "title": "stopwatch",
    "countdown": {
      "mode": "stopwatch",
      "stopwatch": {
        "elapsedMs": 0
      }
    },
    "bindings": {
      "press": {
        "op": "timer.toggle"
      },
      "swipeUp": {
        "op": "timer.lap"
      },
      "swipeDown": {
        "op": "page.prev"
      },
      "doublePress": {
        "op": "timer.lap"
      }
    },
    "start": {
      "countdown": {
        "mode": "stopwatch",
        "stopwatch": {
          "elapsedMs": 0
        }
      }
    }
  } as Widget,
  checklist: {
    "id": "ww-checklist",
    "type": "checklist",
    "title": "groceries",
    "items": [
      {
        "id": "i0",
        "label": "milk",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i1",
        "label": "eggs",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i2",
        "label": "bread",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i3",
        "label": "basil",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "item.toggle"
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "milk",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i1",
          "label": "eggs",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i2",
          "label": "bread",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i3",
          "label": "basil",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        }
      ],
      "selected": 0
    }
  } as Widget,
  packing: {
    "id": "ww-packing",
    "type": "checklist",
    "title": "packing list for a trip",
    "items": [
      {
        "id": "i0",
        "label": "clothes",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i1",
        "label": "toiletries",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i2",
        "label": "phone and charger",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i3",
        "label": "wallet and ID",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i4",
        "label": "medications",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i5",
        "label": "travel documents",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i6",
        "label": "shoes",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i7",
        "label": "sunglasses",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "item.toggle"
      },
      "swipeUp": {
        "op": "item.toggle"
      },
      "swipeDown": {
        "op": "item.toggle"
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "clothes",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i1",
          "label": "toiletries",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i2",
          "label": "phone and charger",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i3",
          "label": "wallet and ID",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i4",
          "label": "medications",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i5",
          "label": "travel documents",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i6",
          "label": "shoes",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i7",
          "label": "sunglasses",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        }
      ],
      "selected": 0
    }
  } as Widget,
  score: {
    "id": "ww-score",
    "type": "list",
    "title": "score, me vs sam",
    "items": [
      {
        "id": "i0",
        "label": "me",
        "value": 0,
        "format": "integer"
      },
      {
        "id": "i1",
        "label": "Sam",
        "value": 0,
        "format": "integer"
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "item.add",
        "delta": 1
      },
      "doublePress": {
        "op": "item.add",
        "delta": -1
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "me",
          "value": 0,
          "format": "integer"
        },
        {
          "id": "i1",
          "label": "Sam",
          "value": 0,
          "format": "integer"
        }
      ],
      "selected": 0
    }
  } as Widget,
  rating: {
    "id": "ww-rating",
    "type": "list",
    "title": "rate trattoria, osteria and risotteria",
    "items": [
      {
        "id": "i0",
        "label": "trattoria",
        "value": 0,
        "domain": {
          "kind": "range",
          "min": 0,
          "max": 5,
          "step": 1
        },
        "format": "pips"
      },
      {
        "id": "i1",
        "label": "osteria",
        "value": 0,
        "domain": {
          "kind": "range",
          "min": 0,
          "max": 5,
          "step": 1
        },
        "format": "pips"
      },
      {
        "id": "i2",
        "label": "risotteria",
        "value": 0,
        "domain": {
          "kind": "range",
          "min": 0,
          "max": 5,
          "step": 1
        },
        "format": "pips"
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "item.add",
        "delta": 1
      },
      "doublePress": {
        "op": "item.add",
        "delta": -1
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "trattoria",
          "value": 0,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 5,
            "step": 1
          },
          "format": "pips"
        },
        {
          "id": "i1",
          "label": "osteria",
          "value": 0,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 5,
            "step": 1
          },
          "format": "pips"
        },
        {
          "id": "i2",
          "label": "risotteria",
          "value": 0,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 5,
            "step": 1
          },
          "format": "pips"
        }
      ],
      "selected": 0
    }
  } as Widget,
  presence: {
    "id": "ww-presence",
    "type": "list",
    "title": "who is free: sam, alex and jo",
    "items": [
      {
        "id": "i0",
        "label": "Sam",
        "value": "unknown",
        "domain": {
          "kind": "enum",
          "options": [
            {
              "id": "free",
              "label": "Free",
              "glyph": "✓"
            },
            {
              "id": "busy",
              "label": "Busy",
              "glyph": "×"
            },
            {
              "id": "unknown",
              "label": "Unknown",
              "glyph": "?"
            }
          ],
          "wrap": true
        },
        "format": "enumLabel"
      },
      {
        "id": "i1",
        "label": "Alex",
        "value": "unknown",
        "domain": {
          "kind": "enum",
          "options": [
            {
              "id": "free",
              "label": "Free",
              "glyph": "✓"
            },
            {
              "id": "busy",
              "label": "Busy",
              "glyph": "×"
            },
            {
              "id": "unknown",
              "label": "Unknown",
              "glyph": "?"
            }
          ],
          "wrap": true
        },
        "format": "enumLabel"
      },
      {
        "id": "i2",
        "label": "Jo",
        "value": "unknown",
        "domain": {
          "kind": "enum",
          "options": [
            {
              "id": "free",
              "label": "Free",
              "glyph": "✓"
            },
            {
              "id": "busy",
              "label": "Busy",
              "glyph": "×"
            },
            {
              "id": "unknown",
              "label": "Unknown",
              "glyph": "?"
            }
          ],
          "wrap": true
        },
        "format": "enumLabel"
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "value.next"
      },
      "doublePress": {
        "op": "value.prev"
      },
      "swipeUp": {
        "op": "value.next"
      },
      "swipeDown": {
        "op": "value.prev"
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "Sam",
          "value": "unknown",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "free",
                "label": "Free",
                "glyph": "✓"
              },
              {
                "id": "busy",
                "label": "Busy",
                "glyph": "×"
              },
              {
                "id": "unknown",
                "label": "Unknown",
                "glyph": "?"
              }
            ],
            "wrap": true
          },
          "format": "enumLabel"
        },
        {
          "id": "i1",
          "label": "Alex",
          "value": "unknown",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "free",
                "label": "Free",
                "glyph": "✓"
              },
              {
                "id": "busy",
                "label": "Busy",
                "glyph": "×"
              },
              {
                "id": "unknown",
                "label": "Unknown",
                "glyph": "?"
              }
            ],
            "wrap": true
          },
          "format": "enumLabel"
        },
        {
          "id": "i2",
          "label": "Jo",
          "value": "unknown",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "free",
                "label": "Free",
                "glyph": "✓"
              },
              {
                "id": "busy",
                "label": "Busy",
                "glyph": "×"
              },
              {
                "id": "unknown",
                "label": "Unknown",
                "glyph": "?"
              }
            ],
            "wrap": true
          },
          "format": "enumLabel"
        }
      ],
      "selected": 0
    }
  } as Widget,
  grades: {
    "id": "ww-grades",
    "type": "list",
    "title": "letter grades",
    "items": [
      {
        "id": "i0",
        "label": "math",
        "value": "A",
        "domain": {
          "kind": "enum",
          "options": [
            {
              "id": "A",
              "label": "A"
            },
            {
              "id": "B",
              "label": "B"
            },
            {
              "id": "C",
              "label": "C"
            },
            {
              "id": "D",
              "label": "D"
            },
            {
              "id": "F",
              "label": "F"
            }
          ],
          "wrap": true
        },
        "format": "letter"
      },
      {
        "id": "i1",
        "label": "english",
        "value": "A",
        "domain": {
          "kind": "enum",
          "options": [
            {
              "id": "A",
              "label": "A"
            },
            {
              "id": "B",
              "label": "B"
            },
            {
              "id": "C",
              "label": "C"
            },
            {
              "id": "D",
              "label": "D"
            },
            {
              "id": "F",
              "label": "F"
            }
          ],
          "wrap": true
        },
        "format": "letter"
      },
      {
        "id": "i2",
        "label": "science",
        "value": "A",
        "domain": {
          "kind": "enum",
          "options": [
            {
              "id": "A",
              "label": "A"
            },
            {
              "id": "B",
              "label": "B"
            },
            {
              "id": "C",
              "label": "C"
            },
            {
              "id": "D",
              "label": "D"
            },
            {
              "id": "F",
              "label": "F"
            }
          ],
          "wrap": true
        },
        "format": "letter"
      },
      {
        "id": "i3",
        "label": "history",
        "value": "A",
        "domain": {
          "kind": "enum",
          "options": [
            {
              "id": "A",
              "label": "A"
            },
            {
              "id": "B",
              "label": "B"
            },
            {
              "id": "C",
              "label": "C"
            },
            {
              "id": "D",
              "label": "D"
            },
            {
              "id": "F",
              "label": "F"
            }
          ],
          "wrap": true
        },
        "format": "letter"
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "value.next"
      },
      "doublePress": {
        "op": "value.prev"
      },
      "swipeUp": {
        "op": "value.prev"
      },
      "swipeDown": {
        "op": "value.next"
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "math",
          "value": "A",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        },
        {
          "id": "i1",
          "label": "english",
          "value": "A",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        },
        {
          "id": "i2",
          "label": "science",
          "value": "A",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        },
        {
          "id": "i3",
          "label": "history",
          "value": "A",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        }
      ],
      "selected": 0
    }
  } as Widget,
  inbox: {
    "id": "ww-inbox",
    "type": "list",
    "title": "inbox with three unread messages",
    "items": [
      {
        "id": "connect",
        "label": "connect gmail",
        "action": {
          "op": "plugin.connect",
          "plugin": "gmail"
        }
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "plugin.connect",
        "plugin": "gmail"
      }
    },
    "dataState": {
      "state": "unconnected"
    },
    "source": {
      "plugin": "gmail",
      "tool": "search",
      "args": {
        "query": "is:unread",
        "max": 3
      }
    },
    "start": {
      "items": [
        {
          "id": "connect",
          "label": "connect gmail",
          "action": {
            "op": "plugin.connect",
            "plugin": "gmail"
          }
        }
      ],
      "selected": 0
    }
  } as Widget,
  deck: {
    "id": "ww-deck",
    "type": "list",
    "title": "math flashcards",
    "items": [
      {
        "id": "i0",
        "label": "7 + 8 = ?",
        "open": {
          "body": "15",
          "target": "sidebar"
        }
      },
      {
        "id": "i1",
        "label": "9 × 6 = ?",
        "open": {
          "body": "54",
          "target": "sidebar"
        }
      },
      {
        "id": "i2",
        "label": "45 ÷ 5 = ?",
        "open": {
          "body": "9",
          "target": "sidebar"
        }
      },
      {
        "id": "i3",
        "label": "12² = ?",
        "open": {
          "body": "144",
          "target": "sidebar"
        }
      },
      {
        "id": "i4",
        "label": "⅔ of 18 = ?",
        "open": {
          "body": "12",
          "target": "sidebar"
        }
      },
      {
        "id": "i5",
        "label": "25% of 80 = ?",
        "open": {
          "body": "20",
          "target": "sidebar"
        }
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "view.open"
      },
      "swipeUp": {
        "op": "page.next"
      },
      "swipeDown": {
        "op": "page.prev"
      }
    },
    "sidebar": {
      "rows": [
        {
          "label": "show answer",
          "open": {
            "body": "Select a card to reveal its answer.",
            "target": "sidebar"
          }
        }
      ]
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "7 + 8 = ?",
          "open": {
            "body": "15",
            "target": "sidebar"
          }
        },
        {
          "id": "i1",
          "label": "9 × 6 = ?",
          "open": {
            "body": "54",
            "target": "sidebar"
          }
        },
        {
          "id": "i2",
          "label": "45 ÷ 5 = ?",
          "open": {
            "body": "9",
            "target": "sidebar"
          }
        },
        {
          "id": "i3",
          "label": "12² = ?",
          "open": {
            "body": "144",
            "target": "sidebar"
          }
        },
        {
          "id": "i4",
          "label": "⅔ of 18 = ?",
          "open": {
            "body": "12",
            "target": "sidebar"
          }
        },
        {
          "id": "i5",
          "label": "25% of 80 = ?",
          "open": {
            "body": "20",
            "target": "sidebar"
          }
        }
      ],
      "selected": 0
    }
  } as Widget,
  text: {
    "id": "ww-text",
    "type": "text",
    "title": "capital of australia",
    "body": "Canberra",
    "bindings": {},
    "start": {}
  } as Widget,
  reader: {
    "id": "ww-reader",
    "type": "reader",
    "title": "water cycle",
    "pages": [
      "The water cycle is the continuous movement of water between Earth’s surface, the atmosphere, and underground.",
      "Heat from the Sun causes evaporation from oceans, lakes, and soil. Plants add water vapor through transpiration.",
      "As moist air rises and cools, condensation forms clouds. When droplets or ice crystals grow heavy, precipitation falls as rain, snow, sleet, or hail.",
      "Water collects in rivers, lakes, glaciers, and oceans. Some soaks into the ground as groundwater, and the cycle begins again."
    ],
    "page": 0,
    "bindings": {
      "press": {
        "op": "page.next"
      },
      "swipeDown": {
        "op": "page.prev"
      },
      "swipeUp": {
        "op": "page.next"
      },
      "doublePress": {
        "op": "page.prev"
      }
    },
    "start": {
      "page": 0
    }
  } as Widget,
  panel: {
    "id": "ww-panel",
    "type": "countdown",
    "title": "25 minute timer",
    "countdown": {
      "endsAt": "2026-11-27T17:58:35.379Z",
      "durationSec": 1500
    },
    "bindings": {
      "press": {
        "op": "timer.pause"
      },
      "swipeUp": {
        "op": "timer.add",
        "seconds": 60
      },
      "swipeDown": {
        "op": "timer.add",
        "seconds": -60
      }
    },
    "sidebar": {
      "rows": [
        {
          "label": "1 min",
          "action": {
            "op": "timer.set",
            "seconds": 60
          }
        },
        {
          "label": "5 min",
          "action": {
            "op": "timer.set",
            "seconds": 300
          }
        },
        {
          "label": "25 min",
          "action": {
            "op": "timer.set",
            "seconds": 1500
          }
        },
        {
          "label": "+1 min",
          "action": {
            "op": "timer.add",
            "seconds": 60
          }
        }
      ]
    },
    "start": {
      "countdown": {
        "endsAt": "2026-11-27T17:58:35.379Z",
        "durationSec": 1500
      }
    }
  } as Widget,
};

/** The instant a still is drawn at: fixed, so the checked-in plates do not drift between runs. */
export const NOW = Date.UTC(2026, 10, 26, 17, 4, 0);

const at = (sec: number) => new Date(NOW + sec * 1000).toISOString();

export type Tile = {
  /** Anchor id, so a link can point at one tile. */
  id: string;
  group: 'figure' | 'rows' | 'prose' | 'chrome';
  /** What the wearer says, in quotes on the page. */
  says: string;
  /** One line: what the tile demonstrates. */
  note: string;
  provenance: 'agent' | 'agent+data' | 'fixture';
  widget?: Widget;
  home?: HomeState;
  /** The bordered row, as the lens would have it. */
  selected?: number;
  /** Draw the sidebar overlay (the panel). */
  sidebar?: boolean;
};

export const TILES: Tile[] = [
  {
    // caption: fresh drafter run, "ten minute timer" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    // The sentence is the intent case's; this is a fresh run of it, not a copy of the test's fixture.
    id: 'countdown',
    group: 'figure',
    says: "ten minute timer",
    note: "Countdown: hero digits, the seconds under them, a rail of the share left.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.countdown,
      countdown: {
        "endsAt": "2026-11-26T17:12:47.000Z",
        "durationSec": 600
      },
      sidebar: {
        "rows": [
          {
            "label": "1 min",
            "action": {
              "op": "timer.set",
              "seconds": 60
            }
          },
          {
            "label": "5 min",
            "action": {
              "op": "timer.set",
              "seconds": 300
            }
          },
          {
            "label": "10 min",
            "action": {
              "op": "timer.set",
              "seconds": 600
            }
          }
        ]
      },
    },
  },
  {
    // caption: fresh drafter run, "what time is it" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    id: 'clock',
    group: 'figure',
    says: "what time is it",
    note: "The same figure, mode clock: no deadline, no rail, reads the device clock.",
    provenance: 'agent',
    widget: AGENT_WIDGETS.clock,
  },
  {
    // caption: fresh drafter run, "start a stopwatch" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    id: 'stopwatch',
    group: 'figure',
    says: "start a stopwatch",
    note: "The same figure, mode stopwatch: time taken, and the lap count in the title slot.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.stopwatch,
      countdown: {
        "mode": "stopwatch",
        "stopwatch": {
          "since": "2026-11-26T17:02:36.580Z",
          "elapsedMs": 0,
          "laps": [
            24500,
            51900
          ]
        }
      },
    },
  },
  {
    // caption: fresh drafter run, "groceries: milk, eggs, bread and basil" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    // The first run of "groceries: milk, eggs, bread and basil" came back thin (the first run of "groceries" drew a one-row list), so the sentence names the content; this is its one run.
    id: 'checklist',
    group: 'rows',
    says: "groceries: milk, eggs, bread and basil",
    note: "Checklist: a bool per row, drawn as ● / ○; press ticks the bordered row.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.checklist,
      items: [
        {
          "id": "i0",
          "label": "milk",
          "value": true,
          "domain": {
            "kind": "bool"
          },
          "done": true
        },
        {
          "id": "i1",
          "label": "eggs",
          "value": true,
          "domain": {
            "kind": "bool"
          },
          "done": true
        },
        {
          "id": "i2",
          "label": "bread",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i3",
          "label": "basil",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        }
      ],
    },
    selected: 2,
  },
  {
    // caption: fresh drafter run, "packing list for a trip" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    // The sentence is the intent case's; this is a fresh run of it, not a copy of the test's fixture.
    id: 'packing',
    group: 'rows',
    says: "packing list for a trip",
    note: "Eight rows in a five-row window: whole rows only, ▲ ▼ in the gutter, no partial line.",
    provenance: 'agent',
    widget: AGENT_WIDGETS.packing,
    selected: 0,
  },
  {
    // caption: fresh drafter run, "keep score, me vs Sam" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    // The sentence is the intent case's; this is a fresh run of it, not a copy of the test's fixture.
    id: 'score',
    group: 'rows',
    says: "keep score, me vs Sam",
    note: "Scored list: a range domain per row, integer cell. Press +1, double press -1.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.score,
      items: [
        {
          "id": "i0",
          "label": "me",
          "value": 3,
          "format": "integer"
        },
        {
          "id": "i1",
          "label": "Sam",
          "value": 2,
          "format": "integer"
        }
      ],
    },
    selected: 0,
  },
  {
    // caption: fresh drafter run, "rate trattoria, osteria and risotteria out of five" — captured 2026-11-27 on
    // gpt-5.6-luna; the bindings are the re-capture after the one-gesture-per-action rule (3 of 3 runs), where
    // the `51d67bd` run had a swipe up repeating the press and two ways to take a point off.
    // The first run of "rate trattoria, osteria and risotteria out of five" came back thin (the first run of "rate these risotto places out of five" drew two rows called "place 1" and "place 2"), so the sentence names the content; this is its one run.
    id: 'rating',
    group: 'rows',
    says: "rate trattoria, osteria and risotteria out of five",
    note: "The same range domain drawn by the pips format instead of the number.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.rating,
      items: [
        {
          "id": "i0",
          "label": "trattoria",
          "value": 4,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 5,
            "step": 1
          },
          "format": "pips"
        },
        {
          "id": "i1",
          "label": "osteria",
          "value": 3,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 5,
            "step": 1
          },
          "format": "pips"
        },
        {
          "id": "i2",
          "label": "risotteria",
          "value": 3,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 5,
            "step": 1
          },
          "format": "pips"
        }
      ],
    },
    selected: 0,
  },
  {
    // caption: fresh drafter run, "who is free: Sam, Alex and Jo" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    id: 'presence',
    group: 'rows',
    says: "who is free: Sam, Alex and Jo",
    note: "Enum domain, enumLabel format: a closed set of words per row, wrapping past its end.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.presence,
      items: [
        {
          "id": "i0",
          "label": "Sam",
          "value": "free",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "free",
                "label": "Free",
                "glyph": "✓"
              },
              {
                "id": "busy",
                "label": "Busy",
                "glyph": "×"
              },
              {
                "id": "unknown",
                "label": "Unknown",
                "glyph": "?"
              }
            ],
            "wrap": true
          },
          "format": "enumLabel"
        },
        {
          "id": "i1",
          "label": "Alex",
          "value": "busy",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "free",
                "label": "Free",
                "glyph": "✓"
              },
              {
                "id": "busy",
                "label": "Busy",
                "glyph": "×"
              },
              {
                "id": "unknown",
                "label": "Unknown",
                "glyph": "?"
              }
            ],
            "wrap": true
          },
          "format": "enumLabel"
        },
        {
          "id": "i2",
          "label": "Jo",
          "value": "unknown",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "free",
                "label": "Free",
                "glyph": "✓"
              },
              {
                "id": "busy",
                "label": "Busy",
                "glyph": "×"
              },
              {
                "id": "unknown",
                "label": "Unknown",
                "glyph": "?"
              }
            ],
            "wrap": true
          },
          "format": "enumLabel"
        }
      ],
    },
    selected: 0,
  },
  {
    // caption: fresh drafter run, "letter grades for math, english, science and history" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    // The first run of "letter grades for math, english, science and history" came back thin (the first run of "letter grades for my classes" drew two classes), so the sentence names the content; this is its one run.
    id: 'grades',
    group: 'rows',
    says: "letter grades for math, english, science and history",
    note: "Enum domain again, letter format: the option’s first letter, one character wide.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.grades,
      items: [
        {
          "id": "i0",
          "label": "math",
          "value": "A",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        },
        {
          "id": "i1",
          "label": "english",
          "value": "B",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        },
        {
          "id": "i2",
          "label": "science",
          "value": "A",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        },
        {
          "id": "i3",
          "label": "history",
          "value": "C",
          "domain": {
            "kind": "enum",
            "options": [
              {
                "id": "A",
                "label": "A"
              },
              {
                "id": "B",
                "label": "B"
              },
              {
                "id": "C",
                "label": "C"
              },
              {
                "id": "D",
                "label": "D"
              },
              {
                "id": "F",
                "label": "F"
              }
            ],
            "wrap": true
          },
          "format": "letter"
        }
      ],
    },
    selected: 0,
  },
  {
    // caption: fresh drafter run, "inbox with three unread messages" — captured 2026-11-27 on gpt-5.6-luna, again
    // after the connection rule (3 of 3 runs): at `51d67bd` this sentence drew three invented rows with nothing
    // behind them, and the band promised a press.
    id: 'inbox',
    group: 'rows',
    says: "inbox with three unread messages",
    note: "No inbox connected, so the widget is the connection: one action row and `not connected` in the title.",
    provenance: 'agent',
    widget: AGENT_WIDGETS.inbox,
    selected: 0,
  },
  {
    // caption: fresh drafter run, "make math flashcards" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    // The sentence is the intent case's; this is a fresh run of it, not a copy of the test's fixture.
    id: 'deck',
    group: 'rows',
    says: "make math flashcards",
    note: "A deck is a list whose cards carry their answer: press turns the card over in the panel.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.deck,
      peek: {
        "itemId": "i0"
      },
    },
    selected: 0,
    sidebar: true,
  },
  {
    // caption: fresh drafter run, "what's the capital of Australia" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    id: 'text',
    group: 'prose',
    says: "what's the capital of Australia",
    note: "A text card: one short answer, no rows, no page indicator.",
    provenance: 'agent',
    widget: AGENT_WIDGETS.text,
  },
  {
    // caption: fresh drafter run, "what is the water cycle" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    // The sentence is the intent case's; this is a fresh run of it, not a copy of the test's fixture.
    id: 'reader',
    group: 'prose',
    says: "what is the water cycle",
    note: "A reader: a few pages of prose, wrapped by the lens’s own measurement, paged by a press.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.reader,
      page: 1,
    },
  },
  {
    // caption: fresh drafter run, "set a 25 minute timer" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    id: 'panel',
    group: 'chrome',
    says: "set a 25 minute timer",
    note: "The panel: the widget’s own rows on a second surface, and the hint band that belongs to it.",
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.panel,
      countdown: {
        "endsAt": "2026-11-26T17:28:31.000Z",
        "durationSec": 1500
      },
      sidebar: {
        "rows": [
          {
            "label": "1 min",
            "action": {
              "op": "timer.set",
              "seconds": 60
            }
          },
          {
            "label": "5 min",
            "action": {
              "op": "timer.set",
              "seconds": 300
            }
          },
          {
            "label": "25 min",
            "action": {
              "op": "timer.set",
              "seconds": 1500
            }
          }
        ]
      },
    },
    sidebar: true,
  },
  {
    // caption: fresh drafter run, "show me my widgets" — captured 2026-11-27 at `51d67bd` on gpt-5.6-luna.
    id: 'home',
    group: 'chrome',
    says: "show me my widgets",
    note: "Home is not a widget: the saved library as a firmware list, border on the last row used.",
    provenance: 'fixture',
    home: {
      "rows": [
        {
          "id": "focus",
          "name": "Focus 25"
        },
        {
          "id": "groceries",
          "name": "Groceries"
        },
        {
          "id": "math",
          "name": "Math flashcards"
        },
        {
          "id": "score",
          "name": "Me vs Sam"
        },
        {
          "id": "water",
          "name": "The water cycle"
        },
        {
          "id": "inbox",
          "name": "Inbox"
        }
      ],
      "border": "focus",
      "order": [
        "focus",
        "groceries",
        "math",
        "score",
        "water",
        "inbox"
      ]
    },
  },
];