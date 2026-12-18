import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, X } from 'lucide-react';
import {
  buildCssFontStack,
  isBundledFontFamily,
  isCssGenericFontFamily,
  MAX_FONT_CHAIN_LENGTH,
  parseFontChainInput,
  PRESET_MONO_PRIMARY,
  PRESET_SANS_PRIMARY,
  PRESET_SERIF_PRIMARY,
  sanitizeFontChain,
  sanitizeFontFamily,
} from '../lib/fonts';
import { getMessages } from '../lib/i18n';
import type { AppSettings, FontStyle } from '../types';

const FONTS: { id: FontStyle; previewFont: string }[] = [
  { id: 'editorial', previewFont: 'var(--preset-serif)' },
  { id: 'serif', previewFont: 'var(--preset-serif)' },
  { id: 'sans', previewFont: 'var(--preset-sans)' },
  { id: 'system', previewFont: 'system-ui' },
];

type LocalFontList =
  | { status: 'idle' | 'loading' | 'error' }
  | { status: 'ready'; families: string[]; focusSelect: boolean };

interface FontChainSettingsProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
}

function isImeCompositionEvent(
  e: React.KeyboardEvent<HTMLInputElement>,
  composingRef: React.RefObject<boolean>
): boolean {
  return Boolean(e.nativeEvent.isComposing || composingRef.current || e.keyCode === 229);
}

interface FontComboInputProps {
  value: string;
  placeholder: string;
  disabled?: boolean;
  isActive?: boolean;
  inputAttr: string;
  pickerAttr: string;
  installedFamilies: string[];
  fontsStatus: LocalFontList['status'];
  selectedKeys?: Set<string>;
  onLoadFonts: () => void;
  onChange: (next: string) => void;
  onSelectOption: (family: string) => void;
  onSubmitText: () => void;
  onCancelDraft?: () => boolean;
  onBlur?: () => void;
  trailingSlot?: React.ReactNode;
  composingRef: React.MutableRefObject<boolean>;
  msg: ReturnType<typeof getMessages>['appearance'];
}

/**
 * Unified combobox input matching Folio's `local-font-control` hairline aesthetic.
 * Replaces native `<datalist>` so Chromium's solid `▼` indicator and unstyled OS popup never appear.
 */
const FontComboInput: React.FC<FontComboInputProps> = ({
  value,
  placeholder,
  disabled = false,
  isActive = false,
  inputAttr,
  pickerAttr,
  installedFamilies,
  fontsStatus,
  selectedKeys,
  onLoadFonts,
  onChange,
  onSelectOption,
  onSubmitText,
  onCancelDraft,
  onBlur,
  trailingSlot,
  composingRef,
  msg,
}) => {
  const [open, setOpen] = useState(false);
  const [isFiltering, setIsFiltering] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const pendingOpenRef = useRef(false);

  const hasFonts = fontsStatus === 'ready' && installedFamilies.length > 0;

  useEffect(() => {
    if (!pendingOpenRef.current) return;
    if (hasFonts) {
      pendingOpenRef.current = false;
      setIsFiltering(false);
      setOpen(true);
      inputRef.current?.focus();
    } else if (fontsStatus === 'error' || fontsStatus === 'ready') {
      pendingOpenRef.current = false;
    }
  }, [fontsStatus, hasFonts]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  const filteredFamilies = useMemo(() => {
    if (!hasFonts) return [];
    if (!isFiltering) return installedFamilies;
    const query = value.trim().toLowerCase();
    if (!query) return installedFamilies;
    if (query.includes(',')) return [];
    const startsWith: string[] = [];
    const contains: string[] = [];
    for (const family of installedFamilies) {
      const lower = family.toLowerCase();
      if (lower.startsWith(query)) {
        startsWith.push(family);
      } else if (lower.includes(query)) {
        contains.push(family);
      }
    }
    return [...startsWith, ...contains];
  }, [hasFonts, isFiltering, installedFamilies, value]);

  useEffect(() => {
    if (!open) setActiveIndex(-1);
  }, [open]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [value, isFiltering]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const option = listboxRef.current?.querySelector<HTMLElement>(
      `[data-font-option-index="${activeIndex}"]`
    );
    option?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    listboxRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  const handleTogglePicker = () => {
    if (disabled) return;
    if (!hasFonts) {
      if (fontsStatus !== 'loading') {
        pendingOpenRef.current = true;
        onLoadFonts();
      }
      return;
    }
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsFiltering(false);
        inputRef.current?.focus();
      }
      return next;
    });
  };

  return (
    <div
      ref={rootRef}
      className={`font-combo ${open ? 'is-open' : ''} ${isActive ? 'is-active' : ''} ${disabled ? 'is-disabled' : ''}`}
      data-font-combo={inputAttr}
    >
      <div className="font-combo-field">
        <input
          ref={inputRef}
          type="text"
          className="font-combo-input"
          data-font-chain-input={inputAttr}
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={open && hasFonts ? listboxId : undefined}
          aria-activedescendant={
            open && activeIndex >= 0 && filteredFamilies[activeIndex]
              ? `${listboxId}-opt-${activeIndex}`
              : undefined
          }
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          aria-label={placeholder}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const committedVal = e.currentTarget.value;
            onChange(committedVal);
            if (hasFonts && committedVal.trim().length > 0) {
              setIsFiltering(true);
              setOpen(true);
            }
          }}
          onChange={(e) => {
            const nextVal = e.target.value;
            onChange(nextVal);
            if (hasFonts && !composingRef.current) {
              setIsFiltering(true);
              setOpen(true);
            }
          }}
          onBlur={() => {
            setOpen(false);
            setIsFiltering(false);
            onBlur?.();
          }}
          onKeyDown={(e) => {
            if (isImeCompositionEvent(e, composingRef)) return;
            if (e.key === 'ArrowDown') {
              if (!hasFonts) return;
              e.preventDefault();
              if (!open) {
                setOpen(true);
                setActiveIndex(filteredFamilies.length > 0 ? 0 : -1);
              } else if (filteredFamilies.length > 0) {
                setActiveIndex((prev) => (prev + 1) % filteredFamilies.length);
              }
              return;
            }
            if (e.key === 'ArrowUp') {
              if (!open || filteredFamilies.length === 0) return;
              e.preventDefault();
              setActiveIndex((prev) =>
                prev <= 0 ? filteredFamilies.length - 1 : prev - 1
              );
              return;
            }
            if (e.key === 'Escape') {
              if (open) {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
                return;
              }
              if (onCancelDraft?.()) {
                e.preventDefault();
                e.stopPropagation();
              }
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              if (open && activeIndex >= 0 && filteredFamilies[activeIndex]) {
                const chosen = filteredFamilies[activeIndex];
                setOpen(false);
                onSelectOption(chosen);
              } else {
                setOpen(false);
                onSubmitText();
              }
            }
          }}
        />
        {trailingSlot && (
          <span
            className="font-combo-trailing"
            onClick={() => {
              setOpen(false);
              setIsFiltering(false);
            }}
          >
            {trailingSlot}
          </span>
        )}
        <button
          type="button"
          className={`font-combo-chevron ${open ? 'is-open' : ''}`}
          data-action={pickerAttr}
          disabled={disabled || fontsStatus === 'loading'}
          tabIndex={-1}
          title={msg.fontChainPickerToggle}
          aria-label={msg.fontChainPickerToggle}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleTogglePicker}
        />
      </div>

      {open && hasFonts && (
        <div
          id={listboxId}
          ref={listboxRef}
          className="font-combo-dropdown"
          role="listbox"
          data-font-dropdown={inputAttr}
          onMouseDown={(e) => e.preventDefault()}
        >
          {filteredFamilies.length > 0 ? (
            filteredFamilies.map((family, idx) => {
              const isSelected = Boolean(selectedKeys?.has(family.toLowerCase()));
              return (
                <button
                  key={family}
                  id={`${listboxId}-opt-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-font-option={family}
                  data-font-option-index={idx}
                  className={`font-combo-option ${idx === activeIndex ? 'is-highlighted' : ''} ${isSelected ? 'is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    setOpen(false);
                    setIsFiltering(false);
                    onSelectOption(family);
                  }}
                >
                  <span className="font-combo-option-label">{family}</span>
                  {isSelected && <Check size={12} strokeWidth={2.2} className="font-combo-check" />}
                </button>
              );
            })
          ) : (
            <div className="font-combo-empty">{msg.fontChainNoMatch}</div>
          )}
        </div>
      )}
    </div>
  );
};

interface FontChainListProps {
  chainKind: 'prose' | 'code';
  items: string[];
  installedFamilies: string[];
  installedMap: Map<string, string> | null;
  fontsStatus: LocalFontList['status'];
  onLoadFonts: () => void;
  placeholder: string;
  genericFallback: 'sans-serif' | 'monospace';
  addActionAttr: string;
  inputAttr: string;
  pickerAttr: string;
  msg: ReturnType<typeof getMessages>['appearance'];
  onChange: (next: string[]) => void;
}

const FontChainList: React.FC<FontChainListProps> = ({
  chainKind,
  items,
  installedFamilies,
  installedMap,
  fontsStatus,
  onLoadFonts,
  placeholder,
  genericFallback,
  addActionAttr,
  inputAttr,
  pickerAttr,
  msg,
  onChange,
}) => {
  const [draft, setDraft] = useState('');
  const [feedback, setFeedback] = useState('');
  const isComposingRef = useRef(false);
  const prevCountRef = useRef(items.length);
  const isAtLimit = items.length >= MAX_FONT_CHAIN_LENGTH;

  useEffect(() => {
    if (items.length < prevCountRef.current) {
      setFeedback('');
    }
    prevCountRef.current = items.length;
  }, [items.length]);

  const selectedKeys = useMemo(
    () => new Set(items.map((item) => item.toLowerCase())),
    [items]
  );

  const appendFamilies = (rawInput: string) => {
    if (isAtLimit) {
      setFeedback(msg.fontChainLimitReached(MAX_FONT_CHAIN_LENGTH));
      return;
    }
    const parsed = parseFontChainInput(rawInput, MAX_FONT_CHAIN_LENGTH + 4).map(
      (name) => installedMap?.get(name.toLowerCase()) || name
    );
    if (parsed.length === 0) {
      setDraft('');
      setFeedback('');
      return;
    }
    const existingKeys = new Set(items.map((item) => item.toLowerCase()));
    const uniqueNew = parsed.filter((name) => !existingKeys.has(name.toLowerCase()));
    if (uniqueNew.length === 0) {
      setFeedback(msg.fontChainDuplicateNotice);
      setDraft('');
      return;
    }
    const merged = sanitizeFontChain([...items, ...uniqueNew], MAX_FONT_CHAIN_LENGTH);
    onChange(merged);
    if (items.length + uniqueNew.length > MAX_FONT_CHAIN_LENGTH) {
      setFeedback(msg.fontChainLimitReached(MAX_FONT_CHAIN_LENGTH));
    } else {
      setFeedback('');
    }
    setDraft('');
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(next);
  };

  const handleRemove = (index: number) => {
    const next = items.filter((_, i) => i !== index);
    onChange(next);
  };

  const inputPlaceholder = isAtLimit
    ? msg.fontChainLimitReached(MAX_FONT_CHAIN_LENGTH)
    : placeholder;

  return (
    <div className="font-chain-editor">
      {items.length > 0 && (
        <div className="font-chain-list" data-font-chain={chainKind}>
          {items.map((family, index) => {
            const isMissing =
              installedMap !== null &&
              !isCssGenericFontFamily(family) &&
              !isBundledFontFamily(family) &&
              !installedMap.has(family.toLowerCase());
            return (
              <div
                key={family.toLowerCase()}
                className="font-chain-item"
                data-font-chain-item={family}
              >
                <span className="font-chain-index">{index + 1}.</span>
                <span
                  className="font-chain-name"
                  title={family}
                  style={{ fontFamily: buildCssFontStack([family, genericFallback]) }}
                >
                  {family}
                </span>
                {isMissing && (
                  <span className="font-chain-missing" title={msg.missingLocalFont(family)}>
                    {msg.fontChainMissingTag}
                  </span>
                )}
                <span className="font-chain-item-actions">
                  <button
                    type="button"
                    className="font-chain-icon-btn"
                    data-action="move-up"
                    disabled={index === 0}
                    title={msg.fontChainMoveUp}
                    aria-label={msg.fontChainMoveUp}
                    onClick={() => handleMove(index, -1)}
                  >
                    <ArrowUp size={11} strokeWidth={1.9} />
                  </button>
                  <button
                    type="button"
                    className="font-chain-icon-btn"
                    data-action="move-down"
                    disabled={index === items.length - 1}
                    title={msg.fontChainMoveDown}
                    aria-label={msg.fontChainMoveDown}
                    onClick={() => handleMove(index, 1)}
                  >
                    <ArrowDown size={11} strokeWidth={1.9} />
                  </button>
                  <button
                    type="button"
                    className="font-chain-icon-btn is-remove"
                    data-action="remove-font"
                    title={msg.fontChainRemove}
                    aria-label={msg.fontChainRemove}
                    onClick={() => handleRemove(index)}
                  >
                    <X size={11} strokeWidth={1.9} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="font-chain-add-row">
        <FontComboInput
          value={draft}
          placeholder={inputPlaceholder}
          disabled={isAtLimit}
          inputAttr={inputAttr}
          pickerAttr={pickerAttr}
          installedFamilies={installedFamilies}
          fontsStatus={fontsStatus}
          selectedKeys={selectedKeys}
          onLoadFonts={onLoadFonts}
          onChange={(nextVal) => {
            setDraft(nextVal);
            if (feedback) setFeedback('');
          }}
          onSelectOption={(family) => appendFamilies(family)}
          onSubmitText={() => appendFamilies(draft)}
          onCancelDraft={() => {
            if (draft === '') return false;
            setDraft('');
            setFeedback('');
            return true;
          }}
          composingRef={isComposingRef}
          msg={msg}
        />
        <button
          type="button"
          className="choice-btn font-chain-add-btn"
          data-action={addActionAttr}
          disabled={isAtLimit || !draft.trim()}
          title={msg.fontChainAdd}
          aria-label={msg.fontChainAdd}
          onClick={() => appendFamilies(draft)}
        >
          <Plus size={13} strokeWidth={1.9} />
        </button>
      </div>

      {feedback && (
        <div
          className="font-chain-feedback"
          data-font-chain-feedback={chainKind}
          role="status"
        >
          {feedback}
        </div>
      )}
    </div>
  );
};

export const FontChainSettings: React.FC<FontChainSettingsProps> = ({
  settings,
  onUpdateSettings,
}) => {
  const [list, setList] = useState<LocalFontList>({ status: 'idle' });
  const loadButtonRef = useRef<HTMLButtonElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const codePrimaryComposingRef = useRef(false);
  const msg = getMessages(settings.language).appearance;

  const selectedCustom = settings.fontStyle === 'custom' ? settings.customFontFamily : '';
  const proseFallbacks = settings.fontFallbackChain || [];
  const codePrimary = settings.codeFontFamily || '';
  const codeFallbacks = settings.codeFontFallbackChain || [];

  const [codePrimaryDraft, setCodePrimaryDraft] = useState(codePrimary);
  const lastCommittedCodePrimaryRef = useRef(codePrimary);
  useEffect(() => {
    if (codePrimary !== lastCommittedCodePrimaryRef.current) {
      lastCommittedCodePrimaryRef.current = codePrimary;
      setCodePrimaryDraft(codePrimary);
    }
  }, [codePrimary]);

  useLayoutEffect(() => {
    if (list.status === 'ready' && list.focusSelect && navigator.userActivation?.isActive) {
      try {
        selectRef.current?.showPicker?.();
      } catch {
        // Ignore NotAllowedError if user activation expired after async local font enumeration
      }
    }
  }, [list]);

  async function loadFonts(focusPrimarySelect: boolean) {
    if (list.status === 'loading') return;
    const fontWindow: Window & {
      queryLocalFonts?: () => Promise<{ family: string }[]>;
    } = window;
    if (!fontWindow.queryLocalFonts) {
      setList({ status: 'error' });
      return;
    }
    setList({ status: 'loading' });
    try {
      const faces = await fontWindow.queryLocalFonts();
      const names = new Set(faces.map((face) => face.family).filter(Boolean));
      const collator = new Intl.Collator(settings.language);
      setList({
        status: 'ready',
        families: [...names].sort(collator.compare),
        focusSelect: focusPrimarySelect && document.activeElement === loadButtonRef.current,
      });
    } catch {
      setList({ status: 'error' });
    }
  }

  const installedFamilies = useMemo(
    () => (list.status === 'ready' ? list.families : []),
    [list]
  );

  const installedMap = useMemo(() => {
    if (list.status !== 'ready') return null;
    const map = new Map<string, string>();
    for (const family of list.families) {
      const key = family.toLowerCase();
      if (!map.has(key)) map.set(key, family);
    }
    return map;
  }, [list]);

  const codePrimarySelectedKeys = useMemo(
    () => (codePrimary ? new Set([codePrimary.toLowerCase()]) : undefined),
    [codePrimary]
  );

  const commitCodePrimary = (rawValue: string) => {
    const parsed = parseFontChainInput(rawValue, MAX_FONT_CHAIN_LENGTH + 4).map(
      (name) => installedMap?.get(name.toLowerCase()) || name
    );
    if (parsed.length === 0) {
      lastCommittedCodePrimaryRef.current = '';
      if (codePrimary !== '') {
        onUpdateSettings({ codeFontFamily: '' });
      }
      setCodePrimaryDraft('');
      return;
    }
    const [primary, ...extraFallbacks] = parsed;
    const patch: Partial<AppSettings> = {};
    lastCommittedCodePrimaryRef.current = primary;
    if (primary !== codePrimary) {
      patch.codeFontFamily = primary;
    }
    if (extraFallbacks.length > 0) {
      const mergedFallbacks = sanitizeFontChain(
        [...codeFallbacks, ...extraFallbacks],
        MAX_FONT_CHAIN_LENGTH
      );
      if (
        mergedFallbacks.length !== codeFallbacks.length ||
        mergedFallbacks.some((f, idx) => f !== codeFallbacks[idx])
      ) {
        patch.codeFontFallbackChain = mergedFallbacks;
      }
    }
    if (Object.keys(patch).length > 0) {
      onUpdateSettings(patch);
    }
    setCodePrimaryDraft(primary);
  };

  const proseSummary = useMemo(() => {
    const parts: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (label: string) => {
      const key = label.toLowerCase();
      if (!label || seen.has(key)) return;
      seen.add(key);
      parts.push(label);
    };
    if (settings.fontStyle === 'custom') {
      if (settings.customFontFamily) pushUnique(settings.customFontFamily);
    } else if (settings.fontStyle === 'system') {
      pushUnique('system-ui');
    } else if (settings.fontStyle === 'serif') {
      pushUnique(PRESET_SERIF_PRIMARY);
    } else if (settings.fontStyle === 'sans') {
      pushUnique(PRESET_SANS_PRIMARY);
    } else {
      pushUnique(`${PRESET_SERIF_PRIMARY} / ${PRESET_SANS_PRIMARY}`);
    }
    for (const family of proseFallbacks) {
      pushUnique(family);
    }
    pushUnique(msg.fontChainSystemFallback);
    return parts.join(' → ');
  }, [settings.fontStyle, settings.customFontFamily, proseFallbacks, msg.fontChainSystemFallback]);

  const codeSummary = useMemo(() => {
    const parts: string[] = [];
    const seen = new Set<string>();
    const pushUnique = (label: string) => {
      const key = label.toLowerCase();
      if (!label || seen.has(key)) return;
      seen.add(key);
      parts.push(label);
    };
    pushUnique(codePrimary || PRESET_MONO_PRIMARY);
    for (const family of codeFallbacks) {
      pushUnique(family);
    }
    pushUnique('monospace');
    return parts.join(' → ');
  }, [codePrimary, codeFallbacks]);

  const statusText =
    list.status === 'error'
      ? msg.localFontsError
      : list.status === 'ready' && list.families.length === 0
        ? msg.noLocalFonts
        : '';

  let pickerButtonText = selectedCustom || msg.selectLocalFont;
  if (list.status === 'loading') pickerButtonText = msg.loadingLocalFonts;
  if (statusText) pickerButtonText = msg.retryLocalFonts;

  const isCodePrimaryDirty = sanitizeFontFamily(codePrimaryDraft) !== codePrimary;
  const codePrimaryMissing =
    installedMap !== null &&
    Boolean(codePrimary) &&
    !isCssGenericFontFamily(codePrimary) &&
    !isBundledFontFamily(codePrimary) &&
    !installedMap.has(codePrimary.toLowerCase());
  const hasCodeCustomization = Boolean(codePrimary) || codeFallbacks.length > 0;
  const showProsePreview = settings.fontStyle === 'custom' || proseFallbacks.length > 0;
  const fontsReady = list.status === 'ready' && list.families.length > 0;

  return (
    <>
      <div
        className="popover-section"
        data-font-chain-section="prose"
        data-local-fonts-ready={fontsReady ? 'true' : 'false'}
      >
        <div className="popover-label">{msg.typographyFont}</div>
        <div className="choice-row">
          {FONTS.map((f) => (
            <button
              key={f.id}
              type="button"
              data-font-id={f.id}
              aria-pressed={settings.fontStyle === f.id}
              className={`choice-btn ${settings.fontStyle === f.id ? 'active' : ''}`}
              style={{ fontFamily: f.previewFont }}
              onClick={() => onUpdateSettings({ fontStyle: f.id })}
            >
              {msg.fonts[f.id]}
            </button>
          ))}
        </div>

        {fontsReady ? (
          <select
            id="local-font-family"
            ref={selectRef}
            className={`choice-btn local-font-control ${selectedCustom ? 'active' : ''}`}
            aria-label={msg.fonts.custom}
            autoFocus={list.status === 'ready' && list.focusSelect}
            value={selectedCustom}
            onChange={(e) =>
              onUpdateSettings({ fontStyle: 'custom', customFontFamily: e.target.value })
            }
          >
            <option value="" disabled hidden>
              {msg.selectLocalFont}
            </option>
            {selectedCustom && !installedFamilies.includes(selectedCustom) && (
              <option value={selectedCustom} disabled>
                {msg.missingLocalFont(selectedCustom)}
              </option>
            )}
            {installedFamilies.map((family) => (
              <option key={family} value={family}>
                {family}
              </option>
            ))}
          </select>
        ) : (
          <>
            <button
              type="button"
              data-font-id="custom"
              ref={loadButtonRef}
              className={`choice-btn local-font-control ${selectedCustom ? 'active' : ''}`}
              title={
                selectedCustom ? `${msg.fonts.custom} · ${selectedCustom}` : msg.selectLocalFont
              }
              aria-haspopup="listbox"
              aria-disabled={list.status === 'loading'}
              onClick={() => loadFonts(true)}
            >
              <span>{pickerButtonText}</span>
            </button>
            {statusText && (
              <div className="local-font-status" role="status">
                {statusText}
              </div>
            )}
          </>
        )}

        <div className="font-chain-subblock">
          <div className="font-chain-header">
            <span className="font-chain-title">
              {msg.fontFallbackTitle}
              {proseFallbacks.length > 0 && (
                <span className="popover-label-count">
                  {proseFallbacks.length}/{MAX_FONT_CHAIN_LENGTH}
                </span>
              )}
            </span>
            <span className="font-chain-header-actions">
              {!fontsReady && (
                <button
                  type="button"
                  className="font-chain-link-btn"
                  data-action="load-local-fonts"
                  disabled={list.status === 'loading'}
                  onClick={() => loadFonts(false)}
                >
                  {list.status === 'loading' ? msg.loadingLocalFonts : msg.fontChainLoadLocal}
                </button>
              )}
              {proseFallbacks.length > 0 && (
                <button
                  type="button"
                  className="font-chain-link-btn"
                  data-action="clear-prose-fallbacks"
                  onClick={() => onUpdateSettings({ fontFallbackChain: [] })}
                >
                  {msg.fontChainClear}
                </button>
              )}
            </span>
          </div>

          <p className="font-chain-hint">
            {settings.fontStyle === 'custom'
              ? msg.fontFallbackCustomHint
              : msg.fontFallbackPresetHint}
          </p>

          <FontChainList
            chainKind="prose"
            items={proseFallbacks}
            installedFamilies={installedFamilies}
            installedMap={installedMap}
            fontsStatus={list.status}
            onLoadFonts={() => loadFonts(false)}
            placeholder={msg.fontFallbackPlaceholder}
            genericFallback="sans-serif"
            addActionAttr="add-prose-fallback"
            inputAttr="prose"
            pickerAttr="toggle-prose-picker"
            msg={msg}
            onChange={(next) => onUpdateSettings({ fontFallbackChain: next })}
          />

          {showProsePreview && (
            <div className="font-chain-preview" data-font-preview="prose">
              <div
                className="font-chain-preview-sample"
                style={{ fontFamily: 'var(--reading-font)' }}
              >
                {msg.fontChainPreviewSample}
              </div>
              <div className="font-chain-summary" title={proseSummary}>
                {proseSummary}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="popover-section" data-font-chain-section="code">
        <div className="popover-label popover-label-row">
          <span className="font-chain-title-inline">
            {msg.codeFontTitle}
            {codeFallbacks.length > 0 && (
              <span className="popover-label-count">
                {codeFallbacks.length}/{MAX_FONT_CHAIN_LENGTH}
              </span>
            )}
          </span>
          {hasCodeCustomization && (
            <button
              type="button"
              className="font-chain-link-btn"
              data-action="reset-code-fonts"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                lastCommittedCodePrimaryRef.current = '';
                setCodePrimaryDraft('');
                onUpdateSettings({ codeFontFamily: '', codeFontFallbackChain: [] });
              }}
            >
              {msg.fontChainReset}
            </button>
          )}
        </div>

        <p className="font-chain-hint">{msg.codeFontHint}</p>

        <div className="font-chain-primary-row">
          <FontComboInput
            value={codePrimaryDraft}
            placeholder={msg.codeFontPrimaryPlaceholder}
            isActive={Boolean(codePrimary)}
            inputAttr="code-primary"
            pickerAttr="toggle-code-primary-picker"
            installedFamilies={installedFamilies}
            fontsStatus={list.status}
            selectedKeys={codePrimarySelectedKeys}
            onLoadFonts={() => loadFonts(false)}
            onChange={(nextVal) => {
              setCodePrimaryDraft(nextVal);
              if (codePrimaryComposingRef.current) return;
              const clean = sanitizeFontFamily(nextVal);
              if (nextVal === '' && codePrimary !== '') {
                lastCommittedCodePrimaryRef.current = '';
                onUpdateSettings({ codeFontFamily: '' });
              } else if (nextVal === clean && clean !== '' && installedMap) {
                const canonical = installedMap.get(clean.toLowerCase());
                if (canonical && canonical !== codePrimary) {
                  lastCommittedCodePrimaryRef.current = canonical;
                  setCodePrimaryDraft(canonical);
                  onUpdateSettings({ codeFontFamily: canonical });
                }
              }
            }}
            onSelectOption={(family) => commitCodePrimary(family)}
            onSubmitText={() => commitCodePrimary(codePrimaryDraft)}
            onCancelDraft={() => {
              if (codePrimaryDraft === codePrimary) return false;
              setCodePrimaryDraft(codePrimary);
              return true;
            }}
            onBlur={() => {
              if (codePrimaryDraft !== codePrimary) {
                commitCodePrimary(codePrimaryDraft);
              }
            }}
            trailingSlot={
              <>
                {codePrimaryMissing && !isCodePrimaryDirty && (
                  <span
                    className="font-chain-missing"
                    data-code-primary-missing="true"
                    title={msg.missingLocalFont(codePrimary)}
                  >
                    {msg.fontChainMissingTag}
                  </span>
                )}
                {isCodePrimaryDirty && (
                  <button
                    type="button"
                    className="font-combo-inline-btn"
                    data-action="apply-code-primary"
                    title={msg.codeFontPrimaryApply}
                    aria-label={msg.codeFontPrimaryApply}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => commitCodePrimary(codePrimaryDraft)}
                  >
                    <Check size={12} strokeWidth={2.1} />
                  </button>
                )}
                {!isCodePrimaryDirty && codePrimary && (
                  <button
                    type="button"
                    className="font-combo-inline-btn"
                    data-action="clear-code-primary"
                    title={msg.codeFontPrimaryClear}
                    aria-label={msg.codeFontPrimaryClear}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      lastCommittedCodePrimaryRef.current = '';
                      setCodePrimaryDraft('');
                      onUpdateSettings({ codeFontFamily: '' });
                    }}
                  >
                    <X size={12} strokeWidth={2} />
                  </button>
                )}
              </>
            }
            composingRef={codePrimaryComposingRef}
            msg={msg}
          />
        </div>

        <FontChainList
          chainKind="code"
          items={codeFallbacks}
          installedFamilies={installedFamilies}
          installedMap={installedMap}
          fontsStatus={list.status}
          onLoadFonts={() => loadFonts(false)}
          placeholder={msg.codeFontFallbackPlaceholder}
          genericFallback="monospace"
          addActionAttr="add-code-fallback"
          inputAttr="code"
          pickerAttr="toggle-code-picker"
          msg={msg}
          onChange={(next) => onUpdateSettings({ codeFontFallbackChain: next })}
        />

        {hasCodeCustomization && (
          <div className="font-chain-preview is-code" data-font-preview="code">
            <div
              className="font-chain-preview-sample"
              style={{ fontFamily: 'var(--font-mono)' }}
            >
              {msg.codeFontPreviewSample}
            </div>
            <div className="font-chain-summary" title={codeSummary}>
              {codeSummary}
            </div>
          </div>
        )}
      </div>
    </>
  );
};
