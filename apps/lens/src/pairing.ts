import {
  BANDS, BRIGHTNESS, CANVAS, centre, fitWords, HOME_TITLE, IDS, INNER_W, titleText,
  type LensPage, type TextBox,
} from '@lod/widget-spec';

/**
 * The pairing state of home (glasses-interaction.md §3): what home shows when it has
 * nothing to launch, not a fourth screen. Same three bands at the same geometry, and
 * the page-indicator gutter is still reserved.
 *
 * Two things it never says. The glasses have no text input, so the band names the
 * phone as where the code goes and the body never invites typing here; and hold is not
 * advertised, because it creates nothing in this state and `hold  ask` would be the
 * exact lie the hint language exists to prevent.
 *
 * The words are Captain Eyes' (normative in §3, acceptance cases 25-27) and belong in
 * packages/widget-spec/src/lens-style.ts; they are here with the same values until that
 * lands, so switching to the import is one line.
 */
export const PAIRING = {
  /** The title's state slot: the most important fact in the slot a wearer already checks. */
  state: 'not paired',
  /** A successful redemption, held in the same slot for a beat so it is not a silent switch. */
  paired: 'paired',
  ask: 'pair this device',
  where: 'enter the code in the even app',
  hint: 'waiting for the phone',
} as const;

/**
 * One line per refusal the pair route can answer, in the hint band's error grammar
 * (`× <reason>`: the band adds the glyph, because `✕` has no glyph in the G2 font).
 * `unpaired` is a 401 on a lens that was paired before, which is a different fact from
 * being offline and needs the opposite response: a new code, not patience.
 */
export const PAIRING_FAILURE = {
  unknown: 'that code doesn\'t exist',
  used: 'that code was already used',
  expired: 'that code expired',
  unpaired: 'this device was unpaired',
  /** The route or the network gave nothing the lens can name: said plainly, never invented. */
  failed: 'couldn\'t reach the studio',
} as const;

/**
 * The phone's side of the same screen. The Even app's WebView is a phone, so it has a
 * keyboard the glasses do not; the field, not the glass, is where the code is typed.
 * Eyes has not written this surface's copy yet, so it stays at the contract's own
 * example and the one verb the state already uses; `pairing.test.ts` pins both.
 */
export const PAIRING_PHONE = {
  placeholder: 'abcd-efgh',
  submit: 'pair',
} as const;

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
