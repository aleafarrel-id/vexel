import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { Slider } from "@astryxdesign/core/Slider";
import { Spinner } from "@astryxdesign/core/Spinner";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import type { NodeDto } from "@vexel/shared/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DownloadIcon,
  ErrorCircleIcon,
  ExitFullscreenIcon,
  FastForwardIcon,
  FullscreenIcon,
  PauseIcon,
  PictureInPictureIcon,
  PlayIcon,
  RepeatIcon,
  RewindIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { formatMediaTime } from "./media-time";

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const SKIP_SECONDS = 10;
const CONTROLS_IDLE_MS = 2800;

/**
 * Custom Astryx-themed HTML5 video player with HTTP Range streaming:
 * - Click video surface to play/pause, double-click to toggle fullscreen.
 * - Auto-hiding bottom overlay dock with interactive scrubber, volume slider,
 *   ±10s skip, repeat, playback speed, Picture-in-Picture, and fullscreen.
 * - Safe EOF seek clamping and automatic same-origin `?proxy=1` fallback on error.
 */
export function VideoPreview({
  node,
  isActive = true,
}: {
  readonly node: NodeDto;
  readonly isActive?: boolean | undefined;
}) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const stageRef = useRef<HTMLElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const pendingRecoveryRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);
  const lastTargetTimeRef = useRef(0);
  const isCompactControls = useMediaQuery("(max-width: 639px)");

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [volume, setVolume] = useState(100);
  const [isMuted, setIsMuted] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPiPActive, setIsPiPActive] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isPointerInControls, setIsPointerInControls] = useState(false);
  const [useProxyStream, setUseProxyStream] = useState(false);
  const [hasError, setHasError] = useState(false);

  const streamUrl = mediaSource.getContentUrl(node.id);
  const proxyUrl = mediaSource.getContentUrl(node.id, { proxy: true });
  const activeVideoSrc = useProxyStream ? proxyUrl : streamUrl;

  const isPiPSupported =
    typeof document !== "undefined" &&
    "pictureInPictureEnabled" in document &&
    Boolean(document.pictureInPictureEnabled);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const revealControls = useCallback(
    (scheduleAutoHide = true) => {
      setControlsVisible(true);
      clearHideTimer();
      if (scheduleAutoHide && isPlaying && !isPointerInControls && scrubTime === null) {
        hideTimerRef.current = window.setTimeout(() => {
          setControlsVisible(false);
        }, CONTROLS_IDLE_MS);
      }
    },
    [clearHideTimer, isPlaying, isPointerInControls, scrubTime],
  );

  useEffect(() => {
    if (!isPlaying || isPointerInControls || scrubTime !== null) {
      clearHideTimer();
      setControlsVisible(true);
      return;
    }
    clearHideTimer();
    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
    }, CONTROLS_IDLE_MS);
    return clearHideTimer;
  }, [clearHideTimer, isPlaying, isPointerInControls, scrubTime]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      setControlsVisible(true);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (hasError) return;
    const el = videoRef.current;
    if (!el) return;
    const onEnterPiP = () => setIsPiPActive(true);
    const onLeavePiP = () => setIsPiPActive(false);
    el.addEventListener("enterpictureinpicture", onEnterPiP);
    el.addEventListener("leavepictureinpicture", onLeavePiP);
    return () => {
      el.removeEventListener("enterpictureinpicture", onEnterPiP);
      el.removeEventListener("leavepictureinpicture", onLeavePiP);
      if (typeof document !== "undefined" && document.pictureInPictureElement === el) {
        void document.exitPictureInPicture().catch(() => {});
      }
    };
  }, [hasError]);

  useEffect(() => {
    return () => {
      clearHideTimer();
    };
  }, [clearHideTimer]);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {
        setIsPlaying(false);
      });
    } else {
      el.pause();
    }
    revealControls(true);
  }, [revealControls]);

  const seekTo = useCallback(
    (requestedSeconds: number) => {
      const el = videoRef.current;
      if (!el) return;
      const total = duration || (Number.isFinite(el.duration) ? el.duration : 0);
      const seekableEnd = el.seekable.length > 0 ? el.seekable.end(el.seekable.length - 1) : total;
      const upperBound = Math.min(
        total > 0 ? total : Number.POSITIVE_INFINITY,
        Number.isFinite(seekableEnd) && seekableEnd > 0 ? seekableEnd : Number.POSITIVE_INFINITY,
      );
      // Leave a small safety margin before EOF so streamed demuxers never overshoot the final frame.
      const maxSafe = Number.isFinite(upperBound)
        ? upperBound > 1
          ? upperBound - 0.35
          : upperBound * 0.95
        : requestedSeconds;
      const clamped = Math.min(Math.max(0, requestedSeconds), Math.max(0, maxSafe));
      lastTargetTimeRef.current = clamped;
      el.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [duration],
  );

  const skipBy = useCallback(
    (delta: number) => {
      const el = videoRef.current;
      if (!el) return;
      seekTo(el.currentTime + delta);
      revealControls(true);
    },
    [revealControls, seekTo],
  );

  const handleVolumeChange = useCallback((next: number | [number, number]) => {
    const val = Array.isArray(next) ? (next[0] ?? 100) : next;
    const clamped = Math.min(100, Math.max(0, Math.round(val)));
    setVolume(clamped);
    setIsMuted(clamped === 0);
    const el = videoRef.current;
    if (el) {
      el.volume = clamped / 100;
      el.muted = clamped === 0;
    }
  }, []);

  const toggleMute = useCallback(() => {
    const el = videoRef.current;
    setIsMuted((prev) => {
      const next = !prev;
      if (el) el.muted = next;
      return next;
    });
    revealControls(true);
  }, [revealControls]);

  const handleRateChange = useCallback((rate: number) => {
    setPlaybackRate(rate);
    const el = videoRef.current;
    if (el) el.playbackRate = rate;
  }, []);

  const toggleFullscreen = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void stage.requestFullscreen();
    }
    revealControls(true);
  }, [revealControls]);

  const togglePiP = useCallback(() => {
    const el = videoRef.current;
    if (!el || !isPiPSupported) return;
    if (document.pictureInPictureElement === el) {
      void document.exitPictureInPicture().catch(() => {});
    } else {
      void el.requestPictureInPicture().catch(() => {});
    }
  }, [isPiPSupported]);

  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLButtonElement ||
        target?.isContentEditable ||
        target?.closest('[role="slider"]')
      ) {
        return;
      }
      if (event.code === "Space" || event.key === "k" || event.key === "K") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        toggleMute();
      } else if (event.key === "f" || event.key === "F") {
        event.preventDefault();
        toggleFullscreen();
      } else if (event.key === "j" || event.key === "J") {
        event.preventDefault();
        skipBy(-SKIP_SECONDS);
      } else if (event.key === "l" || event.key === "L") {
        event.preventDefault();
        skipBy(SKIP_SECONDS);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        handleVolumeChange((isMuted ? 0 : volume) + 10);
        revealControls(true);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        handleVolumeChange((isMuted ? 0 : volume) - 10);
        revealControls(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    handleVolumeChange,
    isActive,
    isMuted,
    revealControls,
    skipBy,
    toggleFullscreen,
    toggleMute,
    togglePlay,
    volume,
  ]);

  const speedMenuItems = useMemo<DropdownMenuOption[]>(
    () =>
      PLAYBACK_RATES.map((rate) => ({
        label: rate === 1 ? "1× (Normal)" : `${rate}×`,
        onClick: () => handleRateChange(rate),
      })),
    [handleRateChange],
  );

  const displayedTime = scrubTime ?? currentTime;
  const shouldHideControls =
    isPlaying && !controlsVisible && !isPointerInControls && scrubTime === null;

  // A pointer-focused control (e.g. the scrubber thumb after a drag) keeps its tooltip open
  // while the dock fades out. Release pointer focus once the dock hides; keyboard focus stays.
  useEffect(() => {
    if (!shouldHideControls) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      controlsRef.current?.contains(active) &&
      !active.matches(":focus-visible")
    ) {
      active.blur();
    }
  }, [shouldHideControls]);

  if (hasError) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to play video"
          description="Your browser cannot decode this video stream. Download the file to play it locally."
          icon={<Icon icon={ErrorCircleIcon} size="lg" color="error" />}
          actions={
            <HStack gap={2}>
              <Button
                variant="secondary"
                label="Try again"
                onClick={() => {
                  pendingRecoveryRef.current = {
                    time: lastTargetTimeRef.current,
                    shouldPlay: false,
                  };
                  setIsBuffering(true);
                  setHasError(false);
                }}
              />
              {mediaSource.allowDownload && (
                <Button
                  variant="primary"
                  label="Download"
                  icon={<Icon icon={DownloadIcon} size="sm" />}
                  href={mediaSource.getDownloadUrl(node.id)}
                />
              )}
            </HStack>
          }
        />
      </Center>
    );
  }

  return (
    <Center axis="both" height="100%" width="100%" padding={4}>
      <VStack
        ref={stageRef}
        data-vexel-video-stage=""
        data-controls-hidden={shouldHideControls ? "true" : "false"}
        hAlign="center"
        vAlign="center"
        onPointerMove={() => revealControls(true)}
        onPointerLeave={() => {
          if (isPlaying && scrubTime === null) {
            setControlsVisible(false);
          }
        }}
        onContextMenu={(event) => {
          if (!mediaSource.allowDownload) {
            event.preventDefault();
          }
        }}
      >
        <video
          ref={videoRef}
          data-vexel-preview-video=""
          src={activeVideoSrc}
          aria-label={`Video preview: ${node.name}`}
          tabIndex={0}
          playsInline
          preload="metadata"
          loop={isLooping}
          controlsList={mediaSource.allowDownload ? undefined : "nodownload"}
          disablePictureInPicture={!mediaSource.allowDownload}
          onClick={togglePlay}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.code === "Space") {
              e.preventDefault();
              e.stopPropagation();
              togglePlay();
            }
          }}
          onDoubleClick={toggleFullscreen}
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            if (Number.isFinite(el.duration)) setDuration(el.duration);
            el.volume = isMuted ? 0 : volume / 100;
            el.muted = isMuted;
            el.playbackRate = playbackRate;
            setIsBuffering(false);
            const pending = pendingRecoveryRef.current;
            if (pending) {
              pendingRecoveryRef.current = null;
              if (pending.time > 0) {
                seekTo(pending.time);
              }
              if (pending.shouldPlay) {
                void el.play().catch(() => {
                  setIsPlaying(false);
                });
              }
            }
          }}
          onDurationChange={(e) => {
            const el = e.currentTarget;
            if (Number.isFinite(el.duration)) setDuration(el.duration);
          }}
          onTimeUpdate={(e) => {
            const time = e.currentTarget.currentTime;
            lastTargetTimeRef.current = time;
            setCurrentTime(time);
          }}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onWaiting={() => setIsBuffering(true)}
          onCanPlay={() => setIsBuffering(false)}
          onPlaying={() => setIsBuffering(false)}
          onError={() => {
            if (!useProxyStream) {
              pendingRecoveryRef.current = {
                time: lastTargetTimeRef.current,
                shouldPlay: isPlaying,
              };
              setUseProxyStream(true);
              return;
            }
            setIsPlaying(false);
            setIsBuffering(false);
            setHasError(true);
          }}
        >
          <track kind="captions" />
        </video>

        {/* Center Buffering Indicator or Calm Play Overlay */}
        {isBuffering ? (
          <VStack data-vexel-video-center-overlay="" hAlign="center" vAlign="center">
            <VStack data-vexel-video-spinner="" hAlign="center" vAlign="center">
              <Spinner size="xl" shade="onMedia" aria-label="Loading video" />
            </VStack>
          </VStack>
        ) : (
          !isPlaying && (
            <VStack data-vexel-video-center-overlay="" hAlign="center" vAlign="center">
              <Button
                data-vexel-video-center-play=""
                variant="primary"
                size="lg"
                isIconOnly
                label="Play video"
                icon={<Icon icon={PlayIcon} size="lg" />}
                onClick={togglePlay}
              />
            </VStack>
          )
        )}

        {/* Bottom Auto-Hiding Control Dock */}
        <VStack
          ref={controlsRef}
          data-vexel-video-controls=""
          data-vexel-media-scrubber=""
          width="100%"
          gap={isCompactControls ? 1.5 : 2}
          paddingInline={isCompactControls ? 3 : 4}
          paddingBlock={isCompactControls ? 2 : 3}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") {
              setIsPointerInControls(true);
            }
          }}
          onPointerLeave={() => setIsPointerInControls(false)}
          onPointerCancel={() => setIsPointerInControls(false)}
        >
          <Slider
            label="Playback position"
            isLabelHidden
            min={0}
            max={duration > 0 ? duration : 1}
            step={0.1}
            value={displayedTime}
            formatValue={formatMediaTime}
            valueDisplay="tooltip"
            isDisabled={duration <= 0}
            width="100%"
            onChange={(val: number | [number, number]) => {
              const next = Array.isArray(val) ? (val[0] ?? 0) : val;
              setScrubTime(next);
            }}
            onChangeEnd={(val: number | [number, number]) => {
              const next = Array.isArray(val) ? (val[0] ?? 0) : val;
              seekTo(next);
              setScrubTime(null);
            }}
          />

          {isCompactControls && (
            <HStack hAlign="between" vAlign="center" width="100%" paddingInline={0.5}>
              <Text data-vexel-video-time="" type="supporting" size="xsm" hasTabularNumbers>
                {formatMediaTime(displayedTime)}
              </Text>
              <Text data-vexel-video-time="" type="supporting" size="xsm" hasTabularNumbers>
                {formatMediaTime(duration)}
              </Text>
            </HStack>
          )}

          <HStack hAlign="between" vAlign="center" gap={2} width="100%" wrap="nowrap">
            <HStack vAlign="center" gap={isCompactControls ? 1 : 1.5} wrap="nowrap">
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label={isPlaying ? "Pause" : "Play"}
                tooltip={dt(isPlaying ? "Pause (Space)" : "Play (Space)")}
                icon={<Icon icon={isPlaying ? PauseIcon : PlayIcon} size="md" />}
                onClick={togglePlay}
              />
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label={`Back ${SKIP_SECONDS} seconds`}
                tooltip={dt(`Back ${SKIP_SECONDS}s (J)`)}
                isDisabled={duration <= 0}
                icon={<Icon icon={RewindIcon} size="sm" />}
                onClick={() => skipBy(-SKIP_SECONDS)}
              />
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label={`Forward ${SKIP_SECONDS} seconds`}
                tooltip={dt(`Forward ${SKIP_SECONDS}s (L)`)}
                isDisabled={duration <= 0}
                icon={<Icon icon={FastForwardIcon} size="sm" />}
                onClick={() => skipBy(SKIP_SECONDS)}
              />

              <HStack data-vexel-video-volume="" vAlign="center" gap={1}>
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  label={isMuted ? "Unmute" : "Mute"}
                  tooltip={dt(isMuted ? "Unmute (M)" : "Mute (M)")}
                  icon={
                    <Icon icon={isMuted || volume === 0 ? VolumeMuteIcon : VolumeIcon} size="sm" />
                  }
                  onClick={toggleMute}
                />
                {!isCompactControls && (
                  <Slider
                    label="Volume"
                    isLabelHidden
                    min={0}
                    max={100}
                    step={1}
                    value={isMuted ? 0 : volume}
                    valueDisplay="none"
                    width={80}
                    onChange={handleVolumeChange}
                  />
                )}
              </HStack>

              {!isCompactControls && (
                <Text data-vexel-video-time="" type="supporting" size="xsm" hasTabularNumbers>
                  {formatMediaTime(displayedTime)} / {formatMediaTime(duration)}
                </Text>
              )}
            </HStack>

            <HStack vAlign="center" gap={isCompactControls ? 0.5 : 1} wrap="nowrap">
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label={isLooping ? "Disable repeat" : "Repeat video"}
                tooltip={dt(isLooping ? "Repeat on" : "Repeat off")}
                icon={
                  <Icon icon={RepeatIcon} size="sm" color={isLooping ? "accent" : "secondary"} />
                }
                onClick={() => setIsLooping((prev) => !prev)}
              />
              <DropdownMenu
                renderTrigger={(triggerProps) => (
                  <Button
                    {...triggerProps}
                    variant="ghost"
                    size="sm"
                    label={`${playbackRate}×`}
                    tooltip={dt("Playback speed")}
                  />
                )}
                placement="above"
                alignment="end"
                menuWidth={136}
                items={speedMenuItems}
              />
              {isPiPSupported && mediaSource.allowDownload && (
                <Button
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  label={isPiPActive ? "Exit picture-in-picture" : "Picture-in-picture"}
                  tooltip={dt(isPiPActive ? "Exit picture-in-picture" : "Picture-in-picture")}
                  icon={
                    <Icon
                      icon={PictureInPictureIcon}
                      size="sm"
                      color={isPiPActive ? "accent" : "secondary"}
                    />
                  }
                  onClick={togglePiP}
                />
              )}
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                tooltip={dt(isFullscreen ? "Exit fullscreen (F)" : "Fullscreen (F)")}
                icon={<Icon icon={isFullscreen ? ExitFullscreenIcon : FullscreenIcon} size="sm" />}
                onClick={toggleFullscreen}
              />
            </HStack>
          </HStack>
        </VStack>
      </VStack>
    </Center>
  );
}
