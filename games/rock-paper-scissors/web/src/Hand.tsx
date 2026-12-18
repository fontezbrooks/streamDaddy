// The three hands: our own shapes, one set, drawn pointing right. The right side is the same drawing mirrored.
// No emoji and no logos. The colour is the side's, set in the stylesheet.
import type { Hand as HandName } from '../../types.ts';

interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
  /** degrees, around the part's left end */
  turn?: number;
}

const WRIST: Part = { x: 0, y: 62, w: 76, h: 76 };
const finger = (x: number, y: number, w: number, h = 27, turn = 0): Part => ({ x, y, w, h, turn });

const SHAPES: Record<HandName, Part[]> = {
  rock: [
    WRIST,
    { x: 52, y: 38, w: 122, h: 124 },
    finger(126, 40, 62, 31), finger(130, 70, 64, 31), finger(128, 100, 62, 31), finger(122, 130, 58, 30),
    finger(84, 92, 62, 32, -14),
  ],
  paper: [
    WRIST,
    finger(76, 22, 66, 28, -62),
    { x: 52, y: 42, w: 92, h: 116 },
    finger(122, 43, 100), finger(122, 72, 114), finger(122, 101, 108), finger(122, 130, 86),
  ],
  scissors: [
    WRIST,
    { x: 52, y: 50, w: 96, h: 108 },
    finger(122, 54, 114, 27, -17), finger(124, 86, 112, 27, 9),
    finger(116, 112, 46, 25), finger(108, 134, 46, 24),
    finger(84, 98, 50, 28, -12),
  ],
};

const rect = ({ x, y, w, h, turn = 0 }: Part) => (
  <rect key={`${x} ${y}`} x={x} y={y} width={w} height={h} rx={Math.min(w, h) / 2.2} transform={`rotate(${turn} ${x + h / 2} ${y + h / 2})`} />
);

type Props = {
  hand: HandName;
  isMirrored: boolean;
  label: string;
};

export function Hand({ hand, isMirrored, label }: Props) {
  const parts = SHAPES[hand].map(rect);
  return (
    <svg className={`rps-hand${isMirrored ? ' rps-mirrored' : ''}`} viewBox="-10 -20 260 240" role="img" aria-label={label}>
      {/* Drawn twice: a light edge behind, so the hand reads on any stream, then the hand in its side's colour. */}
      <g className="rps-hand-edge">{parts}</g>
      <g className="rps-hand-fill">{parts}</g>
    </svg>
  );
}
