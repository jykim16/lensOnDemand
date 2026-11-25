import {
  BANDS, BRIGHTNESS, CANVAS, centre, fitWords, HOME_TITLE, IDS, INNER_W, PAIRING, titleText,
  type LensPage, type TextBox,
} from '@lod/widget-spec';

/** Two 36 px lines in the body band, centred as a block. */
const ROW = 36;
const PAD = 4;
/**
 * The second body line's container. IDS numbers the bands (1-3) and the two overlays
 * (4 digits, 5 sidebar); this line is the only other text container a lens page draws.
 */
const WHERE_ID = 6;

function line(id: number, name: string, y: number, text: string, textColor: number): TextBox {
  return {
    xPosition: 0, yPosition: y, width: CANVAS.width, height: ROW,
    containerID: id, containerName: name,
    content: centre(fitWords(text, INNER_W)),
    textColor, isEventCapture: 0, paddingLength: PAD,
  };
}

/** Home with nothing to launch: the product's name, `not paired`, where the code goes, and what it waits on. */
export function pairingPage(): LensPage {
  const top = BANDS.body.y + (BANDS.body.height - 2 * ROW) / 2;
  return {
    containerTotalNum: 4,
    textObject: [
      {
        xPosition: 0, yPosition: BANDS.title.y, width: CANVAS.width, height: BANDS.title.height,
        containerID: IDS.title, containerName: 'title',
        content: titleText(HOME_TITLE, PAIRING.state),
        textColor: BRIGHTNESS.content, isEventCapture: 0, paddingLength: PAD,
      },
      // Content over secondary: the instruction is what the wearer reads, the phone is where.
      line(IDS.body, 'body', top, PAIRING.ask, BRIGHTNESS.content),
      line(WHERE_ID, 'pairing-where', top + ROW, PAIRING.where, BRIGHTNESS.secondary),
      {
        xPosition: 0, yPosition: BANDS.hint.y, width: CANVAS.width, height: BANDS.hint.height,
        containerID: IDS.hint, containerName: 'hint',
        content: fitWords(PAIRING.hint, INNER_W),
        textColor: BRIGHTNESS.chrome, isEventCapture: 0, paddingLength: PAD,
      },
    ],
    menuMap: {},
    itemOrder: [],
  };
}

/**
 * What the field keeps of what was typed: the separators go, because a code read off a
 * phone screen arrives with dashes and spaces in it and the route ignores them anyway.
 * Case and the O/I/L confusion are the route's business (`registry.ts` normalizeCode),
 * so the lens does not keep a second copy of those rules to drift from.
 *
 * The pair route issues eight characters; a sixteen-character invite code pasted here is
 * kept whole and refused by the route as unknown, rather than silently truncated.
 */
export function enteredCode(value: string): string {
  return value.replace(/[^0-9a-z]/gi, '');
}
