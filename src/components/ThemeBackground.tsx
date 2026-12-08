import React, { useEffect, useRef } from 'react';
import { getCustomThemeAssetUrl } from '../lib/customThemes';
import type { CustomThemeBackgroundPosition, InstalledCustomTheme } from '../types';

interface ThemeBackgroundProps {
  theme: InstalledCustomTheme | null;
}

const PARTICLE_TYPES = new Set(['rain', 'snow', 'fireflies', 'stars', 'leaves']);

const POSITION_MAP: Record<CustomThemeBackgroundPosition, string> = {
  center: 'center center',
  top: 'center top',
  bottom: 'center bottom',
  'top-left': 'left top',
  'top-right': 'right top',
  'bottom-left': 'left bottom',
  'bottom-right': 'right bottom',
};

function drawMapleLeaf(ctx: CanvasRenderingContext2D, size: number) {
  ctx.beginPath();
  // Short delicate stem
  ctx.moveTo(0, size * 0.95);
  ctx.lineTo(0, size * 0.42);
  // 5-lobed golden maple leaf silhouette
  ctx.lineTo(-size * 0.52, size * 0.52);
  ctx.lineTo(-size * 0.34, size * 0.16);
  ctx.lineTo(-size * 0.92, -size * 0.04);
  ctx.lineTo(-size * 0.44, -size * 0.24);
  ctx.lineTo(-size * 0.52, -size * 0.64);
  ctx.lineTo(-size * 0.16, -size * 0.46);
  ctx.lineTo(0, -size * 1.0);
  ctx.lineTo(size * 0.16, -size * 0.46);
  ctx.lineTo(size * 0.52, -size * 0.64);
  ctx.lineTo(size * 0.44, -size * 0.24);
  ctx.lineTo(size * 0.92, -size * 0.04);
  ctx.lineTo(size * 0.34, size * 0.16);
  ctx.lineTo(size * 0.52, size * 0.52);
  ctx.lineTo(0, size * 0.42);
  ctx.closePath();
  ctx.fill();

  // Subtle central vein for tactile warmth
  ctx.save();
  ctx.globalAlpha *= 0.42;
  ctx.strokeStyle = '#92400E';
  ctx.lineWidth = Math.max(0.6, size * 0.06);
  ctx.beginPath();
  ctx.moveTo(0, size * 0.95);
  ctx.lineTo(0, -size * 0.65);
  ctx.moveTo(0, size * 0.05);
  ctx.lineTo(-size * 0.52, -size * 0.05);
  ctx.moveTo(0, size * 0.05);
  ctx.lineTo(size * 0.52, -size * 0.05);
  ctx.stroke();
  ctx.restore();
}

export const ThemeBackground: React.FC<ThemeBackgroundProps> = ({ theme }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const bg = theme?.background;
  const type = bg?.type || 'none';
  const opacity = typeof bg?.opacity === 'number' ? bg.opacity : 0.28;
  const blur = typeof bg?.blur === 'number' ? bg.blur : 0;
  const speed = typeof bg?.speed === 'number' ? bg.speed : 1;
  const objectPosition = bg?.position ? POSITION_MAP[bg.position] : 'center center';
  const assetUrl = getCustomThemeAssetUrl(theme);

  // Pause/resume looping video when window visibility or reduced-motion preference changes
  useEffect(() => {
    if (type !== 'video') return;
    const video = videoRef.current;
    if (!video) return;

    const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const syncPlayback = () => {
      if (document.hidden || Boolean(motionQuery?.matches)) {
        video.pause();
      } else {
        video.play().catch(() => {});
      }
    };

    syncPlayback();
    document.addEventListener('visibilitychange', syncPlayback);
    motionQuery?.addEventListener?.('change', syncPlayback);
    return () => {
      document.removeEventListener('visibilitychange', syncPlayback);
      motionQuery?.removeEventListener?.('change', syncPlayback);
    };
  }, [type, assetUrl]);

  // Lightweight ambient Canvas engine for rain / snow / fireflies / stars / leaves
  useEffect(() => {
    if (!bg || !PARTICLE_TYPES.has(type)) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    let reducedMotion = Boolean(motionQuery?.matches);
    const palette =
      bg.colors && bg.colors.length > 0
        ? bg.colors
        : type === 'leaves'
          ? ['#EAB308', '#F59E0B', '#D97706', '#FACC15']
          : theme?.mode === 'dark'
            ? [theme.colors.accent, '#ffffff']
            : [theme?.colors.accent || '#C96442', theme?.colors.textMuted || '#8B877E'];

    let width = window.innerWidth;
    let height = window.innerHeight;
    let rafId = 0;
    let lastTs = 0;

    const applyCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    applyCanvasSize();

    const count =
      type === 'leaves'
        ? 16
        : type === 'rain'
          ? 58
          : type === 'stars'
            ? 68
            : type === 'fireflies'
              ? 28
              : 44;

    const spawnLeaf = (initialScatter: boolean) => ({
      x: initialScatter
        ? width * (0.18 + Math.random() * 0.82)
        : width * (0.48 + Math.random() * 0.56),
      y: initialScatter
        ? height * (0.04 + Math.random() * 0.88)
        : -18 + Math.random() * height * 0.22,
      r: 8.5 + Math.random() * 7.5,
      vx: -(0.35 + Math.random() * 0.65) * speed,
      vy: (0.48 + Math.random() * 0.68) * speed,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.022 * speed,
      swayAmp: 0.35 + Math.random() * 0.55,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.78 + Math.random() * 0.2,
      color: palette[Math.floor(Math.random() * palette.length)],
    });

    const particles = Array.from({ length: count }, (_, idx) => {
      if (type === 'leaves') {
        const leaf = spawnLeaf(true);
        leaf.color = palette[idx % palette.length];
        return leaf;
      }
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r:
          type === 'rain'
            ? 1
            : type === 'snow'
              ? 1.5 + Math.random() * 2.5
              : type === 'fireflies'
                ? 2 + Math.random() * 2.5
                : 0.8 + Math.random() * 1.6,
        vx: type === 'rain' ? -0.6 * speed : (Math.random() - 0.5) * 0.45 * speed,
        vy:
          type === 'rain'
            ? (5.5 + Math.random() * 4) * speed
            : type === 'snow'
              ? (0.45 + Math.random() * 0.9) * speed
              : (Math.random() - 0.5) * 0.35 * speed,
        rot: 0,
        vrot: 0,
        swayAmp: 0,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.75,
        color: palette[idx % palette.length],
      };
    });

    const drawFrame = (ts: number) => {
      // Normalize particle step against 60Hz baseline so 120Hz/240Hz displays animate at consistent speed
      const dtScale = lastTs > 0 ? Math.min(50, Math.max(0, ts - lastTs)) / 16.667 : 1;
      lastTs = ts;
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (!reducedMotion) {
          if (type === 'leaves') {
            p.x += (p.vx + Math.sin(ts * 0.0011 * speed + p.phase) * p.swayAmp) * dtScale;
            p.y += (p.vy + Math.cos(ts * 0.0009 * speed + p.phase) * 0.14) * dtScale;
            p.rot += p.vrot * dtScale;
            if (p.y > height + 30 || p.x < -30) {
              Object.assign(p, spawnLeaf(false));
            }
          } else {
            p.x += p.vx * dtScale;
            p.y += p.vy * dtScale;
            if (type === 'snow') p.x += Math.sin(ts * 0.001 + p.phase) * 0.25 * dtScale;
            if (type === 'fireflies') {
              p.x += Math.sin(ts * 0.0008 + p.phase) * 0.3 * dtScale;
              p.y += Math.cos(ts * 0.0007 + p.phase) * 0.25 * dtScale;
            }
            if (p.y > height + 16) {
              p.y = -12;
              p.x = Math.random() * width;
            } else if (p.y < -16) {
              p.y = height + 12;
            }
            if (p.x > width + 16) p.x = -12;
            else if (p.x < -16) p.x = width + 12;
          }
        }

        ctx.save();
        if (type === 'leaves') {
          const edgeFade = Math.min(1, Math.max(0, (height - p.y + 20) / 140));
          const flutter = 0.58 + 0.42 * Math.cos(ts * 0.0019 * speed + p.phase);
          ctx.globalAlpha = p.alpha * edgeFade;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.scale(1, flutter);
          ctx.fillStyle = p.color;
          drawMapleLeaf(ctx, p.r);
        } else {
          const twinkle =
            type === 'stars' || type === 'fireflies'
              ? 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(ts * 0.002 * speed + p.phase))
              : 0.75;
          ctx.globalAlpha = twinkle;
          ctx.fillStyle = p.color;
          ctx.strokeStyle = p.color;

          if (type === 'rain') {
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p.x - 3, p.y + 14);
            ctx.stroke();
          } else if (type === 'fireflies') {
            const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3.5);
            grad.addColorStop(0, p.color);
            grad.addColorStop(1, 'transparent');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r * 3.5, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }

      if (!reducedMotion && !document.hidden) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const startOrStop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTs = 0;
      if (!document.hidden) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const handleResize = () => {
      applyCanvasSize();
      if (reducedMotion && !document.hidden) {
        drawFrame(performance.now());
      }
    };

    const handleMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      startOrStop();
    };

    startOrStop();
    window.addEventListener('resize', handleResize);
    document.addEventListener('visibilitychange', startOrStop);
    motionQuery?.addEventListener?.('change', handleMotionChange);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', startOrStop);
      motionQuery?.removeEventListener?.('change', handleMotionChange);
    };
  }, [bg, type, speed, theme?.mode, theme?.colors.accent, theme?.colors.textMuted]);

  if (!theme || !bg || type === 'none') return null;

  const bgColors =
    bg.colors && bg.colors.length > 0
      ? bg.colors
      : [theme.colors.accent, theme.colors.textSecondary || theme.colors.textPrimary, theme.colors.bgElevated || theme.colors.bgCanvas];

  const showStaticImageBackdrop = Boolean(assetUrl && type !== 'video');

  return (
    <div
      className={`theme-bg-layer theme-bg-${type}`}
      aria-hidden="true"
      style={{
        opacity,
        '--theme-bg-c1': bgColors[0],
        '--theme-bg-c2': bgColors[1] || bgColors[0],
        '--theme-bg-c3': bgColors[2] || bgColors[0],
        '--theme-bg-duration': `${Math.round(24 / Math.max(0.3, speed))}s`,
      } as React.CSSProperties}
    >
      {showStaticImageBackdrop && (
        <img
          src={assetUrl!}
          alt=""
          className="theme-bg-media"
          style={{
            objectPosition,
            ...(blur > 0 ? { filter: `blur(${blur}px)`, transform: 'scale(1.06)' } : {}),
          }}
        />
      )}

      {type === 'video' && assetUrl && (
        <video
          ref={videoRef}
          src={assetUrl}
          className="theme-bg-media"
          autoPlay
          loop
          muted
          playsInline
          style={{
            objectPosition,
            ...(blur > 0 ? { filter: `blur(${blur}px)`, transform: 'scale(1.06)' } : {}),
          }}
        />
      )}

      {(type === 'aurora' || type === 'gradient-mesh') && (
        <div className="theme-bg-orbs">
          <span className="theme-bg-orb orb-1" />
          <span className="theme-bg-orb orb-2" />
          <span className="theme-bg-orb orb-3" />
        </div>
      )}

      {PARTICLE_TYPES.has(type) && <canvas ref={canvasRef} className="theme-bg-canvas" />}
    </div>
  );
};
