/**
 * The tile set the widget wall is drawn from — the one module to edit to add, drop or reword
 * a tile. Nothing here draws: the wall calls renderPage() for a widget and homePage() for the
 * library, so what it shows is what the lens itself draws at 576x288.
 *
 * A tile is a caption plus the data the renderer is handed. Every caption is one of three
 * things, and each tile's comment names which:
 *
 *   intent   a case in apps/backend/test/agent-intent.test.ts, verbatim — the drafter has to
 *            answer that sentence with this shape on every run.
 *   agent    a real drafter sentence from the LENS-64 capture: one requestWidget call per
 *            sentence on gpt-5.6-luna, no plugin connections, through the same path
 *            apps/backend/src/agent.ts uses.
 *   fixture  hand-built, because no sentence makes it: home is the saved library, not a widget.
 *
 * Provenance, per widget (`provenance`):
 *
 *   agent       exactly what the drafter returned for the caption (AGENT_WIDGETS below).
 *   agent+data  the drafter's shape with values filled in for a still: a score, a rating, a
 *               remaining time, a card turned over. Shape, domains, formats and bindings are
 *               the model's; only state changed.
 *   fixture     not a widget at all (home).
 *
 * The retired counter type appears nowhere: the schema still accepts it for widgets already
 * stored, but no tile shows a shape the drafter no longer authors.
 *
 * A fixture that stops being a legal widget fails CI rather than a page: test/wall-fixtures.ts
 * parses every tile's widget through WidgetSchema and withDefaults(), so the schema is the
 * gate and this module needs no runtime check of its own.
 */
import type { HomeState, Widget } from '@lod/widget-spec';

/**
 * The raw capture: what requestWidget returned, frozen. Only the `id` field was rewritten;
 * everything else is the model's. A tile that changes a value does it in TILES below, so the
 * shapes here stay exactly as the drafter authored them.
 */
export const AGENT_WIDGETS = {
  "text": {
    "id": "ww-what-s-the",
    "type": "text",
    "title": "Capital of Australia",
    "body": "Canberra",
    "bindings": {},
    "start": {}
  },
  "countdown": {
    "id": "ww-ten-minute",
    "type": "countdown",
    "title": "10-Minute Timer",
    "countdown": {
      "endsAt": "2026-11-27T00:26:36.776Z",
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
        "endsAt": "2026-11-27T00:26:36.776Z",
        "durationSec": 600
      }
    }
  },
  "clock": {
    "id": "ww-what-time-",
    "type": "countdown",
    "title": "Current Time",
    "countdown": {
      "mode": "clock"
    },
    "bindings": {},
    "start": {
      "countdown": {
        "mode": "clock"
      }
    }
  },
  "stopwatch": {
    "id": "ww-start-a-st",
    "type": "countdown",
    "title": "Stopwatch",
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
  },
  "timerPanel": {
    "id": "ww-set-a-25-m",
    "type": "countdown",
    "title": "25-Minute Timer",
    "countdown": {
      "endsAt": "2026-11-27T00:41:39.534Z",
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
          "label": "Start 25 min",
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
        },
        {
          "label": "-1 min",
          "action": {
            "op": "timer.add",
            "seconds": -60
          }
        }
      ]
    },
    "start": {
      "countdown": {
        "endsAt": "2026-11-27T00:41:39.534Z",
        "durationSec": 1500
      }
    }
  },
  "checklist": {
    "id": "ww-groceries-",
    "type": "checklist",
    "title": "Groceries",
    "items": [
      {
        "id": "i0",
        "label": "Milk",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i1",
        "label": "Eggs",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i2",
        "label": "Bread",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i3",
        "label": "Apples",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i4",
        "label": "Vegetables",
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
          "label": "Milk",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i1",
          "label": "Eggs",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i2",
          "label": "Bread",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i3",
          "label": "Apples",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i4",
          "label": "Vegetables",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        }
      ],
      "selected": 0
    }
  },
  "packing": {
    "id": "ww-packing-li",
    "type": "checklist",
    "title": "Trip Packing List",
    "items": [
      {
        "id": "i0",
        "label": "Clothes",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i1",
        "label": "Toiletries",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i2",
        "label": "Phone & charger",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i3",
        "label": "Travel documents",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i4",
        "label": "Medications",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i5",
        "label": "Wallet & keys",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i6",
        "label": "Shoes",
        "value": false,
        "domain": {
          "kind": "bool"
        },
        "done": false
      },
      {
        "id": "i7",
        "label": "Reusable water bottle",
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
          "label": "Clothes",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i1",
          "label": "Toiletries",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i2",
          "label": "Phone & charger",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i3",
          "label": "Travel documents",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i4",
          "label": "Medications",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i5",
          "label": "Wallet & keys",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i6",
          "label": "Shoes",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        },
        {
          "id": "i7",
          "label": "Reusable water bottle",
          "value": false,
          "domain": {
            "kind": "bool"
          },
          "done": false
        }
      ],
      "selected": 0
    }
  },
  "score": {
    "id": "ww-keep-score",
    "type": "list",
    "title": "Me vs Sam",
    "items": [
      {
        "id": "i0",
        "label": "Me",
        "value": 0,
        "domain": {
          "kind": "range",
          "min": 0,
          "max": 999,
          "step": 1
        },
        "format": "integer"
      },
      {
        "id": "i1",
        "label": "Sam",
        "value": 0,
        "domain": {
          "kind": "range",
          "min": 0,
          "max": 999,
          "step": 1
        },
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
          "label": "Me",
          "value": 0,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 999,
            "step": 1
          },
          "format": "integer"
        },
        {
          "id": "i1",
          "label": "Sam",
          "value": 0,
          "domain": {
            "kind": "range",
            "min": 0,
            "max": 999,
            "step": 1
          },
          "format": "integer"
        }
      ],
      "selected": 0
    }
  },
  "inbox": {
    "id": "ww3-inbox-with",
    "type": "list",
    "title": "Unread Inbox",
    "items": [
      {
        "id": "i0",
        "label": "Unread message 1"
      },
      {
        "id": "i1",
        "label": "Unread message 2"
      },
      {
        "id": "i2",
        "label": "Unread message 3"
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "item.open"
      }
    },
    "source": {
      "plugin": "gmail",
      "tool": "search",
      "args": {
        "query": "is:unread",
        "maxResults": 3
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "Unread message 1"
        },
        {
          "id": "i1",
          "label": "Unread message 2"
        },
        {
          "id": "i2",
          "label": "Unread message 3"
        }
      ],
      "selected": 0
    }
  },
  "reader": {
    "id": "ww-what-is-th",
    "type": "reader",
    "title": "The Water Cycle",
    "pages": [
      "The water cycle is the continuous movement of water between Earth’s surface, the atmosphere, and underground.",
      "1. Evaporation: Sunlight warms water in oceans, lakes, and rivers, turning it into vapor. Plants also release vapor through transpiration.",
      "2. Condensation: Water vapor rises, cools, and forms tiny droplets that gather into clouds.",
      "3. Precipitation: Droplets combine and fall as rain, snow, sleet, or hail.",
      "4. Collection and runoff: Water gathers in rivers, lakes, oceans, and groundwater, then the cycle begins again."
    ],
    "page": 0,
    "bindings": {
      "press": {
        "op": "page.next"
      },
      "swipeDown": {
        "op": "page.next"
      },
      "swipeUp": {
        "op": "page.prev"
      },
      "doublePress": {
        "op": "page.prev"
      }
    },
    "start": {
      "page": 0
    }
  },
  "deck": {
    "id": "ww-make-math-",
    "type": "list",
    "title": "Math Flashcards",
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
        "label": "12 − 5 = ?",
        "open": {
          "body": "7",
          "target": "sidebar"
        }
      },
      {
        "id": "i2",
        "label": "6 × 4 = ?",
        "open": {
          "body": "24",
          "target": "sidebar"
        }
      },
      {
        "id": "i3",
        "label": "36 ÷ 6 = ?",
        "open": {
          "body": "6",
          "target": "sidebar"
        }
      },
      {
        "id": "i4",
        "label": "9 × 7 = ?",
        "open": {
          "body": "63",
          "target": "sidebar"
        }
      },
      {
        "id": "i5",
        "label": "45 ÷ 5 = ?",
        "open": {
          "body": "9",
          "target": "sidebar"
        }
      }
    ],
    "selected": 0,
    "bindings": {
      "press": {
        "op": "view.open"
      },
      "doublePress": {
        "op": "view.close"
      }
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
          "label": "12 − 5 = ?",
          "open": {
            "body": "7",
            "target": "sidebar"
          }
        },
        {
          "id": "i2",
          "label": "6 × 4 = ?",
          "open": {
            "body": "24",
            "target": "sidebar"
          }
        },
        {
          "id": "i3",
          "label": "36 ÷ 6 = ?",
          "open": {
            "body": "6",
            "target": "sidebar"
          }
        },
        {
          "id": "i4",
          "label": "9 × 7 = ?",
          "open": {
            "body": "63",
            "target": "sidebar"
          }
        },
        {
          "id": "i5",
          "label": "45 ÷ 5 = ?",
          "open": {
            "body": "9",
            "target": "sidebar"
          }
        }
      ],
      "selected": 0
    }
  },
  "rating": {
    "id": "ww-rate-these",
    "type": "list",
    "title": "Risotto Place Ratings",
    "items": [
      {
        "id": "i0",
        "label": "Place 1",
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
        "label": "Place 2",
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
      }
    },
    "sidebar": {
      "rows": [
        {
          "label": "-1",
          "action": {
            "op": "item.add",
            "delta": -1
          }
        },
        {
          "label": "Clear ratings",
          "action": {
            "op": "value.next"
          }
        }
      ]
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "Place 1",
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
          "label": "Place 2",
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
  },
  "presence": {
    "id": "ww3-who-is-fre",
    "type": "list",
    "title": "Who's free",
    "items": [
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
              "id": "maybe",
              "label": "Maybe",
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
              "id": "maybe",
              "label": "Maybe",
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
              "id": "maybe",
              "label": "Maybe",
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
                "id": "maybe",
                "label": "Maybe",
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
                "id": "maybe",
                "label": "Maybe",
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
                "id": "maybe",
                "label": "Maybe",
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
  },
  "grades": {
    "id": "ww2-letter-gra",
    "type": "list",
    "title": "Class Letter Grades",
    "items": [
      {
        "id": "i0",
        "label": "Math",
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
          ]
        },
        "format": "letter"
      },
      {
        "id": "i1",
        "label": "English",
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
          ]
        },
        "format": "letter"
      },
      {
        "id": "i2",
        "label": "Science",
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
          ]
        },
        "format": "letter"
      },
      {
        "id": "i3",
        "label": "History",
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
          ]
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
        "op": "item.add",
        "delta": -1
      },
      "swipeUp": {
        "op": "value.prev"
      }
    },
    "start": {
      "items": [
        {
          "id": "i0",
          "label": "Math",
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
            ]
          },
          "format": "letter"
        },
        {
          "id": "i1",
          "label": "English",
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
            ]
          },
          "format": "letter"
        },
        {
          "id": "i2",
          "label": "Science",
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
            ]
          },
          "format": "letter"
        },
        {
          "id": "i3",
          "label": "History",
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
            ]
          },
          "format": "letter"
        }
      ],
      "selected": 0
    }
  }
} satisfies Record<string, Widget>;

/** One frozen instant, so a still is a still: the countdown and the stopwatch read from it. */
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
  // ── figure: one presenter, three clocks ───────────────────────────────────────
  {
    id: 'countdown',
    // caption: intent case, "ten minute timer" — the remainder is moved so the digits read 08:47.
    group: 'figure',
    says: 'ten minute timer',
    note: 'Countdown: hero digits, the seconds under them, a rail of the share left.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.countdown,
      countdown: { ...AGENT_WIDGETS.countdown.countdown!, endsAt: at(527), durationSec: 600 },
      // The drafter's fourth row ("+1 min") repeated the swipeUp gesture, which the schema refuses:
      // a panel that repeats a gesture teaches the wearer the gesture is optional. The swipe keeps it.
      sidebar: { rows: AGENT_WIDGETS.countdown.sidebar!.rows.filter((row) => row.action?.op !== 'timer.add') },
    },
  },
  {
    id: 'clock',
    // caption: drafter run, "what time is it" — the widget is exactly what came back.
    group: 'figure',
    says: 'what time is it',
    note: 'The same figure, mode clock: no deadline, no rail, reads the device clock.',
    provenance: 'agent',
    widget: AGENT_WIDGETS.clock,
  },
  {
    id: 'stopwatch',
    // caption: drafter run, "start a stopwatch" — the elapsed time and two laps are the still.
    group: 'figure',
    says: 'start a stopwatch',
    note: 'The same figure, mode stopwatch: time taken, and the lap count in the title slot.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.stopwatch,
      countdown: {
        mode: 'stopwatch',
        stopwatch: { since: new Date(NOW - 83_420).toISOString(), elapsedMs: 0, laps: [24_500, 51_900] },
      },
    },
  },

  // ── rows: one presenter, the row's domain decides its cell ────────────────────
  {
    id: 'checklist',
    // caption: the plain request "groceries"; the captured run that produced this shape was
    // "groceries, ticking", and the first two rows are ticked for the still.
    group: 'rows',
    says: 'groceries',
    note: 'Checklist: a bool per row, drawn as ● / ○; press ticks the bordered row.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.checklist,
      items: AGENT_WIDGETS.checklist.items!.map((it, i) => ({ ...it, value: i < 2, done: i < 2 })),
      selected: 2,
    },
    selected: 2,
  },
  {
    id: 'packing',
    // caption: intent case, "packing list for a trip" — the widget is exactly what came back.
    group: 'rows',
    says: 'packing list for a trip',
    note: 'Eight rows in a five-row window: whole rows only, ▲ ▼ in the gutter, no partial line.',
    provenance: 'agent',
    widget: AGENT_WIDGETS.packing,
    selected: 0,
  },
  {
    id: 'score',
    // caption: intent case, "keep score, me vs Sam" — the two scores are the still.
    group: 'rows',
    says: 'keep score, me vs Sam',
    note: 'Scored list: a range domain per row, integer cell. Press +1, double press -1.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.score,
      items: AGENT_WIDGETS.score.items!.map((it, i) => ({ ...it, value: i === 0 ? 3 : 2 })),
    },
    selected: 0,
  },
  {
    id: 'rating',
    // caption: drafter run, "rate these risotto places out of five" — the places and pips are the still.
    group: 'rows',
    says: 'rate these risotto places out of five',
    note: 'The same range domain drawn by the pips format instead of the number.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.rating,
      items: [
        { ...AGENT_WIDGETS.rating.items![0]!, label: 'Trattoria', value: 4 },
        { ...AGENT_WIDGETS.rating.items![1]!, label: 'Osteria', value: 3 },
      ],
    },
    selected: 0,
  },
  {
    id: 'presence',
    // caption: drafter run, "who is free: Sam, Alex and Jo" — the three answers are the still.
    group: 'rows',
    says: 'who is free: Sam, Alex and Jo',
    note: 'Enum domain, enumLabel format: a closed set of words per row, wrapping past its end.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.presence,
      items: AGENT_WIDGETS.presence.items!.map((it, i) => ({ ...it, value: ['free', 'busy', 'maybe'][i]! })),
    },
    selected: 0,
  },
  {
    id: 'grades',
    // caption: drafter run, "letter grades for my classes" — the four letters are the still.
    group: 'rows',
    says: 'letter grades for my classes',
    note: 'Enum domain again, letter format: the option\u2019s first letter, one character wide.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.grades,
      items: AGENT_WIDGETS.grades.items!.map((it, i) => ({ ...it, value: ['A', 'B', 'A', 'C'][i]! })),
    },
    selected: 0,
  },
  {
    id: 'inbox',
    // caption: drafter run, "inbox with three unread messages" — the three messages are the still.
    group: 'rows',
    says: 'inbox with three unread messages',
    note: 'Plugin rows: a gmail source, and each row opens the message as prose on a press.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.inbox,
      items: [
        {
          id: 'i0',
          label: 'Dana · lease renewal',
          ref: 'msg-1',
          open: { title: 'Dana Whitfield', body: 'Renewal is ready to sign. Same terms, one more year, and the parking spot is included this time.' },
        },
        {
          id: 'i1',
          label: 'Ravi · Q4 numbers',
          ref: 'msg-2',
          open: { title: 'Ravi Menon', body: 'Numbers are in for the quarter: two points over plan, and the churn we were worried about did not happen.' },
        },
        {
          id: 'i2',
          label: 'Studio · tomorrow',
          ref: 'msg-3',
          open: { title: 'Studio front desk', body: 'Your session moved to 9:00 tomorrow. The room is the same one, third floor, bring the laptop.' },
        },
      ],
    },
    selected: 1,
  },
  {
    id: 'deck',
    // caption: intent case, "make math flashcards" — the card turned over is the still.
    group: 'rows',
    says: 'make math flashcards',
    note: 'A deck is a list whose cards carry their answer: press turns the card over in the panel.',
    provenance: 'agent+data',
    widget: { ...AGENT_WIDGETS.deck, peek: { itemId: 'i0' } },
    selected: 0,
    sidebar: true,
  },

  // ── prose: the same presenter as the reader ──────────────────────────────────
  {
    id: 'text',
    // caption: drafter run, "what's the capital of Australia" — the widget is exactly what came back.
    group: 'prose',
    says: "what's the capital of Australia",
    note: 'A text card: one short answer, no rows, no page indicator.',
    provenance: 'agent',
    widget: AGENT_WIDGETS.text,
  },
  {
    id: 'reader',
    // caption: intent case, "what is the water cycle" — the page number is the still.
    group: 'prose',
    says: 'what is the water cycle',
    note: 'A reader: five pages of prose, wrapped by the lens\u2019s own measurement, paged by a press.',
    provenance: 'agent+data',
    widget: { ...AGENT_WIDGETS.reader, page: 1 },
  },

  // ── chrome: what the widget wears, and what is not a widget ───────────────────
  {
    id: 'panel',
    // caption: drafter run, "set a 25 minute timer" — the remaining time is the still.
    group: 'chrome',
    says: 'set a 25 minute timer',
    note: 'The panel: the widget\u2019s own rows on a second surface, and the hint band that belongs to it.',
    provenance: 'agent+data',
    widget: {
      ...AGENT_WIDGETS.timerPanel,
      countdown: { ...AGENT_WIDGETS.timerPanel.countdown!, endsAt: at(1471), durationSec: 1500 },
      // Same trim as the countdown: the "+1 min" and "-1 min" rows repeated timer.add on the swipes.
      sidebar: { rows: AGENT_WIDGETS.timerPanel.sidebar!.rows.filter((row) => row.action?.op !== 'timer.add') },
    },
    sidebar: true,
  },
  {
    id: 'home',
    // caption: fixture — home is not a widget, so no drafter sentence makes it; this is the plain
    // request that brings the saved library up.
    group: 'chrome',
    says: 'show me my widgets',
    note: 'Home is not a widget: the saved library as a firmware list, border on the last row used.',
    provenance: 'fixture',
    home: {
      rows: [
        { id: 'focus', name: 'Focus 25' },
        { id: 'groceries', name: 'Groceries' },
        { id: 'math', name: 'Math flashcards' },
        { id: 'score', name: 'Me vs Sam' },
        { id: 'water', name: 'The water cycle' },
        { id: 'inbox', name: 'Inbox' },
      ],
      border: 'focus',
      order: ['focus', 'groceries', 'math', 'score', 'water', 'inbox'],
    },
  },
];
