import React, { useLayoutEffect, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import KEYS from '/imports/utils/keys';
import DraggableTextArea from './DragAndDrop';
import { pollTypes } from '../service';
import Styled from '../styles';

const QUESTION_MAX_INPUT_CHARS = 1200;
const MIN_ROWS = 3;
// What decides how tall the placeholder renders, copied from the field to its hidden copy.
const MIRRORED_STYLES = [
  'width', 'box-sizing', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-style', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height',
  'letter-spacing', 'word-spacing', 'text-transform', 'white-space', 'word-break',
  'overflow-wrap', 'tab-size',
];

const intlMessages = defineMessages({
  questionAndOptionsPlaceholder: {
    id: 'app.poll.questionAndoptions.label',
    description: 'poll input questions and options label',
  },
  questionLabel: {
    id: 'app.poll.question.label',
    description: '',
  },
  optionalQuestionLabel: {
    id: 'app.poll.optionalQuestion.label',
    description: '',
  },
  newPollLabel: {
    id: 'app.poll.newPoll.label',
    description: 'heading above the poll question input',
  },
});

interface PollQuestionAreaProps {
  customInput: boolean;
  optList: Array<{ val: string }>;
  warning: string | null;
  type: string | null;
  error: string | null;
  questionAndOptions: string | string[];
  handleTextareaChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  setIsPasting: (isPasting: boolean) => void;
  handlePollLetterOptions: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  question: string | string[];
}

const PollQuestionArea: React.FC<PollQuestionAreaProps> = ({
  customInput,
  optList,
  warning,
  error,
  type,
  questionAndOptions,
  handleTextareaChange,
  setIsPasting,
  handlePollLetterOptions,
  textareaRef,
  question,
}) => {
  const POLL_SETTINGS = window.meetingClientSettings.public.poll;
  const MAX_INPUT_CHARS = POLL_SETTINGS.maxTypedAnswerLength;
  const intl = useIntl();
  const hasOptionError = (customInput && optList.length === 0 && error);
  const hasWarning = (customInput && warning);
  const hasQuestionError = (type === pollTypes.Response
    && questionAndOptions.length === 0 && error);
  const questionsAndOptionsPlaceholder = intlMessages.questionAndOptionsPlaceholder;
  const questionPlaceholder = (type === pollTypes.Response)
    ? intlMessages.questionLabel
    : intlMessages.optionalQuestionLabel;
  const placeholder = intl.formatMessage(customInput ? questionsAndOptionsPlaceholder
    : questionPlaceholder);
  const [rows, setRows] = useState(MIN_ROWS);
  const isEmpty = (customInput ? questionAndOptions : question).length === 0;

  // The custom input placeholder is a multi-line format example, and a placeholder cannot
  // be scrolled. While the field is empty it gets enough rows to show the whole example as
  // rendered (wrapped lines included), following the locale, the font size and the width.
  // The rows are kept while the user types, so the field does not shrink under the text.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!customInput) {
      setRows(MIN_ROWS);
      return undefined;
    }
    if (!el || !isEmpty) return undefined;

    // The placeholder is measured on a hidden copy of the field, so the live field's value
    // (and its undo history) is never touched.
    const mirror = document.createElement('textarea');
    mirror.setAttribute('aria-hidden', 'true');
    mirror.tabIndex = -1;
    mirror.style.cssText = 'position:absolute;top:0;left:0;height:0;visibility:hidden;'
      + 'overflow:hidden;pointer-events:none;';
    el.parentElement?.appendChild(mirror);

    const fitPlaceholder = () => {
      const style = window.getComputedStyle(el);
      const lineHeight = parseFloat(style.lineHeight);
      if (!(lineHeight > 0)) return;
      MIRRORED_STYLES.forEach((property) => {
        mirror.style.setProperty(property, style.getPropertyValue(property));
      });
      mirror.value = placeholder;
      const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      const placeholderHeight = mirror.scrollHeight - padding;
      setRows(Math.max(MIN_ROWS, Math.ceil(placeholderHeight / lineHeight)));
    };

    fitPlaceholder();
    const observer = new ResizeObserver(fitPlaceholder);
    observer.observe(el);
    return () => {
      observer.disconnect();
      mirror.remove();
    };
  }, [customInput, isEmpty, placeholder, textareaRef]);
  // Custom input swaps the library's textarea for the drag-and-drop one, which needs the
  // two extra props to turn a dropped file into poll options.
  const dragAndDropProps = customInput
    ? { as: DraggableTextArea, MAX_INPUT_CHARS, handleTextareaChange }
    : {};
  return (
    <Styled.PollQuestionAreaWrapper>
      {!customInput && (
        <Styled.SectionHeading>
          {intl.formatMessage(intlMessages.newPollLabel)}
        </Styled.SectionHeading>
      )}
      <Styled.PollQuestionArea
        $hasError={Boolean(hasQuestionError || hasOptionError)}
        data-test="pollQuestionArea"
        value={customInput ? questionAndOptions : question}
        onChange={handleTextareaChange}
        onPaste={(e: React.ClipboardEvent) => { e.stopPropagation(); setIsPasting(true); }}
        onCut={(e: React.ClipboardEvent) => { e.stopPropagation(); }}
        onCopy={(e: React.ClipboardEvent) => { e.stopPropagation(); }}
        onKeyPress={(event: React.KeyboardEvent) => {
          if (event.key === KEYS.ENTER && customInput) {
            handlePollLetterOptions();
          }
        }}
        rows={rows}
        cols={35}
        maxLength={QUESTION_MAX_INPUT_CHARS}
        aria-label={placeholder}
        placeholder={placeholder}
        // The panel owns focus (it refocuses whenever the custom-input mode flips), so the
        // library's own autofocus stays off to keep a single owner.
        autoFocus={false}
        // eslint-disable-next-line react/jsx-props-no-spreading
        {...dragAndDropProps}
        ref={textareaRef}
      />
      {hasQuestionError || hasOptionError ? (
        <Styled.InputError>{error}</Styled.InputError>
      ) : (
        null
      )}
      {hasWarning ? (
        <Styled.Warning>{warning}</Styled.Warning>
      ) : (
        null
      )}
    </Styled.PollQuestionAreaWrapper>
  );
};

export default PollQuestionArea;
