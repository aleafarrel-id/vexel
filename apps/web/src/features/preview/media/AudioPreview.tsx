import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { DropdownMenu, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Slider } from "@astryxdesign/core/Slider";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { type NodeDto, formatBytes, splitFileNameExtension } from "@vexel/shared/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DownloadIcon,
  ErrorCircleIcon,
  FastForwardIcon,
  MusicIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  RewindIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from "../../../lib/icons";
import { useNodeMediaSource } from "../../../lib/media-source";
import { useDesktopTooltip } from "../../../lib/use-desktop-tooltip";
import { type AudioTrackMetadata, extractAudioMetadata, formatAudioTime } from "./audio-metadata";

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;
const SKIP_SECONDS = 10;

export function AudioPreview({
  node,
  isActive = true,
}: {
  readonly node: NodeDto;
  readonly isActive?: boolean | undefined;
}) {
  const mediaSource = useNodeMediaSource();
  const dt = useDesktopTooltip();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [metadata, setMetadata] = useState<AudioTrackMetadata>({
    title: null,
    artist: null,
    album: null,
    coverUrl: null,
  });
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [volume, setVolume] = useState(100);
  const [isMuted, setIsMuted] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [useProxyStream, setUseProxyStream] = useState(false);
  const [hasError, setHasError] = useState(false);
  const pendingRecoveryRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);
  const lastTargetTimeRef = useRef(0);

  const streamUrl = mediaSource.getContentUrl(node.id);
  const proxyUrl = mediaSource.getContentUrl(node.id, { proxy: true });
  const activeAudioSrc = useProxyStream ? proxyUrl : streamUrl;

  // Probe leading 2 MiB via Range to extract embedded album art & track tags.
  useEffect(() => {
    const controller = new AbortController();
    let createdCoverUrl: string | null = null;

    void extractAudioMetadata({
      url: proxyUrl,
      mimeType: node.mimeType,
      totalSize: node.size,
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) {
        if (result.coverUrl) URL.revokeObjectURL(result.coverUrl);
        return;
      }
      createdCoverUrl = result.coverUrl;
      setMetadata(result);
    });

    return () => {
      controller.abort();
      if (createdCoverUrl) {
        URL.revokeObjectURL(createdCoverUrl);
      }
    };
  }, [node.mimeType, node.size, proxyUrl]);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {
        setIsPlaying(false);
      });
    } else {
      el.pause();
    }
  }, []);

  const seekTo = useCallback(
    (requestedSeconds: number) => {
      const el = audioRef.current;
      if (!el) return;
      const total = duration || (Number.isFinite(el.duration) ? el.duration : 0);
      const seekableEnd = el.seekable.length > 0 ? el.seekable.end(el.seekable.length - 1) : total;
      const upperBound = Math.min(
        total > 0 ? total : Number.POSITIVE_INFINITY,
        Number.isFinite(seekableEnd) && seekableEnd > 0 ? seekableEnd : Number.POSITIVE_INFINITY,
      );
      // Leave a small safety margin before EOF so streamed FLAC/VBR demuxers never overshoot the final frame.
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
      const el = audioRef.current;
      if (!el) return;
      seekTo(el.currentTime + delta);
    },
    [seekTo],
  );

  const handleVolumeChange = useCallback((next: number | [number, number]) => {
    const val = Array.isArray(next) ? (next[0] ?? 100) : next;
    const clamped = Math.min(100, Math.max(0, Math.round(val)));
    setVolume(clamped);
    setIsMuted(clamped === 0);
    const el = audioRef.current;
    if (el) {
      el.volume = clamped / 100;
      el.muted = clamped === 0;
    }
  }, []);

  const toggleMute = useCallback(() => {
    const el = audioRef.current;
    setIsMuted((prev) => {
      const next = !prev;
      if (el) el.muted = next;
      return next;
    });
  }, []);

  const handleRateChange = useCallback((rate: number) => {
    setPlaybackRate(rate);
    const el = audioRef.current;
    if (el) el.playbackRate = rate;
  }, []);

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
      if (event.code === "Space") {
        event.preventDefault();
        togglePlay();
      } else if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        toggleMute();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isActive, toggleMute, togglePlay]);

  const speedMenuItems = useMemo<DropdownMenuOption[]>(
    () =>
      PLAYBACK_RATES.map((rate) => ({
        label: rate === 1 ? "1× (Normal)" : `${rate}×`,
        onClick: () => handleRateChange(rate),
      })),
    [handleRateChange],
  );

  const { stem, extension } = splitFileNameExtension(node.name);
  const displayTitle = metadata.title || stem || node.name;
  const formatLabel = extension ? extension.slice(1).toUpperCase() : "AUDIO";
  const artistAlbum = [metadata.artist, metadata.album].filter(Boolean).join(" · ");
  const subtitle = artistAlbum || `${formatLabel} · ${formatBytes(node.size)}`;
  const displayedTime = scrubTime ?? currentTime;

  if (hasError) {
    return (
      <Center axis="both" height="100%" width="100%" padding={6}>
        <EmptyState
          isCompact
          headingLevel={2}
          title="Unable to play audio"
          description="Your browser cannot decode this audio stream. Download the file to play it locally."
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
    <Center axis="both" height="100%" width="100%" padding={6}>
      <VStack
        data-vexel-audio-stage=""
        hAlign="center"
        gap={6}
        width="min(480px, calc(100vw - 2rem))"
      >
        {/* Album Art or Calm Music Fallback */}
        <VStack
          data-vexel-audio-art={metadata.coverUrl ? "cover" : "fallback"}
          hAlign="center"
          vAlign="center"
        >
          {metadata.coverUrl ? (
            <img
              data-vexel-audio-art-img=""
              src={metadata.coverUrl}
              alt={displayTitle}
              draggable={false}
            />
          ) : (
            <VStack data-vexel-audio-art-fallback="" hAlign="center" vAlign="center">
              <Icon icon={MusicIcon} size="lg" color="accent" />
            </VStack>
          )}
        </VStack>

        {/* Track Info + Volume Row (positioned directly above progress bar) */}
        <HStack hAlign="between" vAlign="end" gap={4} width="100%">
          <VStack data-vexel-truncate-wrap="" gap={1} width="100%">
            <Heading level={2} maxLines={1}>
              {displayTitle}
            </Heading>
            <Text type="supporting" display="block" maxLines={1}>
              {subtitle}
            </Text>
          </VStack>

          <HStack data-vexel-audio-volume="" vAlign="center" gap={1.5}>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              label={isMuted ? "Unmute" : "Mute"}
              tooltip={dt(isMuted ? "Unmute" : "Mute")}
              icon={<Icon icon={isMuted || volume === 0 ? VolumeMuteIcon : VolumeIcon} size="sm" />}
              onClick={toggleMute}
            />
            <Slider
              label="Volume"
              isLabelHidden
              min={0}
              max={100}
              step={1}
              value={isMuted ? 0 : volume}
              valueDisplay="none"
              width={96}
              onChange={handleVolumeChange}
            />
          </HStack>
        </HStack>

        {/* Interactive Seek Scrubber */}
        <VStack data-vexel-media-scrubber="" gap={1} width="100%">
          <Slider
            label="Playback position"
            isLabelHidden
            min={0}
            max={duration > 0 ? duration : 1}
            step={0.1}
            value={displayedTime}
            formatValue={formatAudioTime}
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
          <HStack hAlign="between" vAlign="center" width="100%">
            <Text type="supporting" size="xsm" hasTabularNumbers>
              {formatAudioTime(displayedTime)}
            </Text>
            <Text type="supporting" size="xsm" hasTabularNumbers>
              {formatAudioTime(duration)}
            </Text>
          </HStack>
        </VStack>

        {/* Main Transport Controls */}
        <HStack hAlign="center" vAlign="center" gap={3} width="100%">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            label={isLooping ? "Disable repeat" : "Repeat track"}
            tooltip={dt(isLooping ? "Repeat on" : "Repeat off")}
            icon={<Icon icon={RepeatIcon} size="sm" color={isLooping ? "accent" : "secondary"} />}
            onClick={() => setIsLooping((prev) => !prev)}
          />
          <Button
            variant="ghost"
            size="md"
            isIconOnly
            label={`Back ${SKIP_SECONDS} seconds`}
            tooltip={dt(`Back ${SKIP_SECONDS}s`)}
            isDisabled={duration <= 0}
            icon={<Icon icon={RewindIcon} size="md" />}
            onClick={() => skipBy(-SKIP_SECONDS)}
          />
          <Button
            data-vexel-audio-play-btn={isPlaying ? "playing" : "paused"}
            variant="primary"
            size="lg"
            isIconOnly
            label={isPlaying ? "Pause" : "Play"}
            tooltip={dt(isPlaying ? "Pause" : "Play")}
            icon={<Icon icon={isPlaying ? PauseIcon : PlayIcon} size="lg" />}
            onClick={togglePlay}
          />
          <Button
            variant="ghost"
            size="md"
            isIconOnly
            label={`Forward ${SKIP_SECONDS} seconds`}
            tooltip={dt(`Forward ${SKIP_SECONDS}s`)}
            isDisabled={duration <= 0}
            icon={<Icon icon={FastForwardIcon} size="md" />}
            onClick={() => skipBy(SKIP_SECONDS)}
          />
          <DropdownMenu
            renderTrigger={(triggerProps) => (
              <Button
                {...triggerProps}
                variant="ghost"
                size="sm"
                label={`${playbackRate}×`}
                aria-label={`Playback speed ${playbackRate}x`}
                tooltip={dt("Playback speed")}
              />
            )}
            placement="above"
            alignment="end"
            menuWidth={136}
            items={speedMenuItems}
          />
        </HStack>

        <audio
          ref={audioRef}
          data-vexel-hidden-input=""
          src={activeAudioSrc}
          aria-label={`Audio player: ${displayTitle}`}
          preload="metadata"
          loop={isLooping}
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            if (Number.isFinite(el.duration)) setDuration(el.duration);
            el.volume = isMuted ? 0 : volume / 100;
            el.muted = isMuted;
            el.playbackRate = playbackRate;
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
            setHasError(true);
          }}
        >
          <track kind="captions" />
        </audio>
      </VStack>
    </Center>
  );
}
