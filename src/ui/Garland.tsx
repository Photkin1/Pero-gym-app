// Гирлянда под шапкой в новогодней теме. Не мигает: не отвлекает и не тратит батарею.
import { useWindowDimensions } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';

const COLORS = ['#ff5a52', '#f0c05a', '#5fc98f', '#7fb4ff'];
const SAG = 9;
const TOP = 2;

export function Garland() {
  const { width } = useWindowDimensions();
  const swags = Math.max(3, Math.round(width / 120));
  const w = width / swags;
  let d = `M0 ${TOP}`;
  for (let i = 0; i < swags; i++) d += ` Q${(i + 0.5) * w} ${TOP + SAG * 2} ${(i + 1) * w} ${TOP}`;
  const bulbs = Array.from({ length: swags * 4 }, (_, i) => {
    const u = ((i % 4) + 0.5) / 4;
    return { x: (Math.floor(i / 4) + u) * w, y: TOP + 4 * SAG * u * (1 - u), color: COLORS[i % COLORS.length] };
  });
  return (
    <Svg width={width} height={24} pointerEvents="none" accessible={false}>
      <Path d={d} stroke="#3c5a4c" strokeWidth={1.4} fill="none" />
      {bulbs.map((b, i) => (
        <G key={i}>
          <Circle cx={b.x} cy={b.y + 5} r={6.5} fill={b.color} opacity={0.16} />
          <Circle cx={b.x} cy={b.y + 5} r={3} fill={b.color} />
        </G>
      ))}
    </Svg>
  );
}
