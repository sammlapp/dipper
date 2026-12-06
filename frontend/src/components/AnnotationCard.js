import { useState, useEffect, useCallback, useRef, memo } from 'react';
import { basename } from 'pathe';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import CancelIcon from '@mui/icons-material/Cancel';
import QuestionMarkIcon from '@mui/icons-material/QuestionMark';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import FocusViewIcon from '@mui/icons-material/CenterFocusStrong';
import FrequencyLine, { NEAR_BLACK, NEAR_WHITE } from './FrequencyLine';
import SpectrogramContextMenu from './SpectrogramContextMenu';

// Only one clip plays at a time: starting a clip pauses whichever was playing before.
let currentlyPlaying = null;

/**
 * One clip under review: spectrogram (click to play, right-click for the context menu),
 * yes/no/uncertain control, optional comment box, optional rank and score.
 * The annotation lives in `clipData[annotationColumn]`.
 */
const AnnotationCard = memo(function AnnotationCard({
  clipData,
  annotationColumn,
  rank = null,
  score = null,
  referenceFrequency = null, // Hz; draws a line over the spectrogram when set
  referenceLineLight = false,
  placeholderAspect, // CSS aspect-ratio of the spectrogram, so a missing image keeps the card's size
  showComments = false,
  showFileName = true,
  showBinaryControls = true,
  isActive = false,
  isSelected = false,
  isMultiSelect = false,
  onAnnotationChange, // (label) => void; label is 'yes' | 'no' | 'uncertain' | null (reset)
  onCommentChange,
  onCommentCommit,
  onCardClick,
  onOpenFocus, // when set, shows a button that opens this clip in the focus view
  onPlayPause, // receives {togglePlayPause, pause, play} while this card is the active one
  audioRootPath = '',
  isDesktop = false,
}) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [error, setError] = useState('');
  const [contextMenu, setContextMenu] = useState(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const audioRef = useRef(null);

  const {
    file = '',
    start_time = 0,
    end_time = 0,
    comments = '',
    spectrogram_base64 = null,
    audio_base64 = null,
    frequency_range = null,
    time_range = null,
  } = clipData;

  const annotation = clipData[annotationColumn] || null;

  const audioUrl = audio_base64 ? `data:audio/wav;base64,${audio_base64}` : null;

  const pause = useCallback(() => {
    if (audioRef.current) audioRef.current.pause();
    setIsPlaying(false);
  }, []);

  const play = useCallback(async () => {
    if (!audioRef.current) return;
    try {
      if (currentlyPlaying && currentlyPlaying !== audioRef.current) currentlyPlaying.pause();
      currentlyPlaying = audioRef.current;
      await audioRef.current.play();
      setIsPlaying(true);
    } catch (err) {
      setError('Failed to play audio: ' + err.message);
    }
  }, []);

  const togglePlayPause = useCallback(async () => {
    if (!audioUrl) return;
    if (audioRef.current && !audioRef.current.paused) pause();
    else await play();
  }, [audioUrl, pause, play]);

  useEffect(() => {
    if (onPlayPause && isActive) onPlayPause({ togglePlayPause, pause, play });
  }, [onPlayPause, isActive, togglePlayPause, pause, play]);

  // Clips pause when they scroll out of use (page/bin change unmounts the card)
  useEffect(() => () => {
    if (currentlyPlaying === audioRef.current) currentlyPlaying = null;
  }, []);

  const handleSpectrogramClick = useCallback(async (event) => {
    if (isMultiSelect || event.shiftKey || event.metaKey || event.ctrlKey) return;
    await togglePlayPause();
  }, [togglePlayPause, isMultiSelect]);

  const handleContextMenu = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY });
  }, []);

  const options = [
    { value: 'yes', label: 'Yes', key: 'A', Icon: CheckCircleIcon },
    { value: 'no', label: 'No', key: 'S', Icon: CancelIcon },
    { value: 'uncertain', label: 'Uncertain', key: 'D', Icon: QuestionMarkIcon },
    { value: 'unlabeled', label: 'Reset', key: 'F', Icon: RestartAltIcon },
  ];
  const BADGE = { yes: '✓ Yes', no: '✕ No', uncertain: '? Uncertain' };

  // Comment text is local so typing doesn't re-render the whole grid; it syncs to the store after a pause.
  const [localComment, setLocalComment] = useState(comments || '');
  const commentTimeout = useRef(null);
  useEffect(() => { setLocalComment(comments || ''); }, [comments]);
  useEffect(() => () => clearTimeout(commentTimeout.current), []);
  const handleCommentChange = (event) => {
    const text = event.target.value;
    setLocalComment(text);
    clearTimeout(commentTimeout.current);
    commentTimeout.current = setTimeout(() => onCommentChange && onCommentChange(text), 500);
  };
  // Leaving the text box sends the comment to the store right away and asks it to save
  const handleCommentBlur = () => {
    clearTimeout(commentTimeout.current);
    if (onCommentChange) onCommentChange(localComment);
    if (onCommentCommit) onCommentCommit();
  };

  const handleCardClick = useCallback((event) => {
    const interactive = event.target.closest('button, input, textarea');
    if (!interactive && onCardClick) onCardClick(event);
  }, [onCardClick]);

  const stateClass = annotation ? ` st-${annotation}` : '';
  const selectionClass = isMultiSelect
    ? (isSelected ? (isActive ? ' active-clip-multi' : ' selected-clip') : '')
    : (isActive ? ' active-clip' : '');

  return (
    <>
      <div
        className={`annotation-card${stateClass}${selectionClass}`}
        onClick={handleCardClick}
      >
        {audioUrl && (
          <audio
            ref={audioRef}
            src={audioUrl}
            preload="metadata"
            onTimeUpdate={() => audioRef.current && setCurrentTime(audioRef.current.currentTime)}
            onLoadedMetadata={() => audioRef.current && setDuration(audioRef.current.duration)}
            onEnded={() => { setIsPlaying(false); setCurrentTime(0); }}
          />
        )}

        <div
          className={`annotation-spectrogram-container ${audioUrl ? 'clickable' : ''}`}
          onClick={handleSpectrogramClick}
          onContextMenu={handleContextMenu}
          title={audioUrl ? (isPlaying ? 'Click to pause audio' : 'Click to play audio') : 'Audio not available'}
          style={{ position: 'relative' }}
        >
          {spectrogram_base64 ? (
            <div className="rv-spec-frame">
              <img src={`data:image/png;base64,${spectrogram_base64}`} alt="Spectrogram" />
              {referenceFrequency !== null && (
                <FrequencyLine frequency={referenceFrequency} frequencyRange={frequency_range} color={referenceLineLight ? NEAR_WHITE : NEAR_BLACK} />
              )}
            </div>
          ) : (
            <div className="spectrogram-placeholder" style={{ aspectRatio: placeholderAspect }}>
              <img src="/icon.svg" alt="Loading" className="placeholder-icon app-icon" />
              <div className="placeholder-text">Loading spectrogram...</div>
            </div>
          )}

          {onOpenFocus && (
            <button
              type="button"
              className="rv-focus-btn"
              title="Open this clip in the focus view"
              onClick={(e) => { e.stopPropagation(); onOpenFocus(); }}
            >
              <FocusViewIcon style={{ fontSize: 14 }} />
            </button>
          )}
          <span className="rv-badge">{BADGE[annotation] || 'Unreviewed'}</span>
          {duration > 0 && (
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${(currentTime / duration) * 100}%` }} />
            </div>
          )}
          {error && <div className="annotation-error">{error}</div>}
        </div>

        <div className="annotation-card-content">
          {(rank !== null || score !== null) && (
            <div className="rv-card-meta">
              {rank !== null && <span className="rv-rank">#{rank}</span>}
              {score !== null && (
                <>
                  <span className="rv-score-bar"><i style={{ width: `${Math.max(0, Math.min(1, score)) * 100}%` }} /></span>
                  <b className="rv-score-value">{score.toFixed(2)}</b>
                </>
              )}
            </div>
          )}

          {showFileName && (
            <div className="file-info">
              <div className="file-name" title={file}>{file ? basename(file) : 'Unknown file'}</div>
              <div className="time-info">
                <span>{start_time.toFixed(1)}s</span>
                {end_time && end_time !== start_time && <span> - {end_time.toFixed(1)}s</span>}
              </div>
            </div>
          )}

          {showBinaryControls && (
            <div className="annotation-control">
              <div className="binary-annotation-control">
                <div className="segmented-control">
                  {options.map(({ value, label, key, Icon }) => (
                    <button
                      key={value}
                      className={`segment ${value}${value === annotation ? ' active' : ''}`}
                      onClick={() => onAnnotationChange(value === 'unlabeled' ? null : value)}
                      title={`${label} (${key})`}
                    >
                      <Icon />
                      <small>{key}</small>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {showComments && (
            <div className="comments-field">
              <textarea
                placeholder="Add comments..."
                value={localComment}
                onChange={handleCommentChange}
                onBlur={handleCommentBlur}
                className="comment-textarea"
                rows={2}
              />
            </div>
          )}
        </div>
      </div>

      {contextMenu && (
        <SpectrogramContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          filePath={file}
          audioRootPath={audioRootPath}
          audioBase64={audio_base64}
          spectrogramBase64={spectrogram_base64}
          clipLabel={`${file ? basename(file).replace(/\.[^.]+$/, '') : 'clip'}_${start_time}-${end_time}`}
          isDesktop={isDesktop}
        />
      )}
    </>
  );
});

export default AnnotationCard;
