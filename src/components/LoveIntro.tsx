import { useEffect, type CSSProperties } from 'react';

const HEART = 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z';
const Heart = ({ className, style }: { className: string; style?: CSSProperties }) =>
  <svg className={className} style={style} viewBox="0 0 24 24" aria-hidden="true"><path d={HEART}/></svg>;

/** Phone-only greeting on page load. Leaves by itself after the animation, or on a tap. */
export function LoveIntro({ onDone }: { onDone: () => void }) {
  useEffect(() => { const timer = setTimeout(onDone, 6000); return () => clearTimeout(timer); }, [onDone]);
  return <div className="love-intro" onClick={onDone}>
    {Array.from({ length: 16 }, (_, i) => <Heart key={i} className="love-float" style={{
      left: `${(i * 37 + 5) % 96}%`, width: 14 + (i * 11) % 24,
      animationDelay: `${(i * .43) % 2.6}s`, animationDuration: `${3.4 + (i % 5) * .45}s`,
    }}/>)}
    <div className="love-heart"><Heart className="love-beat"/></div>
    <h1 aria-label="사랑해 미니야">{[...'사랑해 미니야'].map((char, i) =>
      <span key={i} aria-hidden="true" style={{ '--i': i } as CSSProperties}>{char}</span>)}<Heart className="love-mark"/></h1>
    <p>오늘도 세상에서 제일 예쁜 우리 미니<br/>지금도 충분히 예쁘지만, 살짝만 구경해 볼까?</p>
    <small>화면을 톡 누르면 시작해요</small>
  </div>;
}
