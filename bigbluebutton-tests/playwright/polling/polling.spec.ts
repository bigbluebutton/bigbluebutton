import { initializePages } from '../core/helpers';
import { test } from '../core/setup/fixtures';
import { Polling } from './poll';

test.describe.parallel('Polling', { tag: '@ci' }, () => {
  let polling: Polling;

  test.beforeEach(async ({ browser, context }, testInfo) => {
    polling = new Polling(browser, context);
    await initializePages(polling, browser, { isMultiUser: true, testInfo });
  });

  test.describe('Manage', () => {
    test('Create poll', { tag: '@cluster' }, async () => {
      await polling.createPoll();
    });

    test('Create anonymous poll', async () => {
      await polling.pollAnonymous();
    });

    test('Create quick poll - from the slide', async () => {
      await polling.quickPoll();
    });

    test('Create poll with user response', async () => {
      await polling.pollUserResponse();
    });

    test('Stop a poll manually', async () => {
      await polling.stopPoll();
    });

    test('Manage response choices', async () => {
      await polling.manageResponseChoices();
    });

    test('Start a poll without presentation', async () => {
      await polling.startPollWithoutPresentation();
    });

    test('Custom input', async () => {
      await polling.customInput();
    });

    test('Custom answer named like the vote count label keeps its text', async () => {
      await polling.customAnswerNamedLikeVoteCount();
    });

    test('Allow multiple choices', async () => {
      await polling.allowMultipleChoices();
    });
  });

  test.describe('Results', () => {
    test('Poll results in chat message', async () => {
      await polling.pollResultsOnChat();
    });

    test('Poll results on whiteboard', { tag: '@cluster' }, async () => {
      await polling.pollResultsOnWhiteboard();
    });

    test('Poll results in a different presentation', async () => {
      await polling.pollResultsInDifferentPresentation();
    });

    test('Publishing poll results restores a hidden presentation', async () => {
      await polling.publishingResultsRestoresHiddenPresentation();
    });
  });

  test.describe('Quiz', () => {
    test('Quiz answer can be changed before submitting', async () => {
      await polling.quizAnswerCanBeChangedBeforeSubmitting();
    });

    test('Quiz live results mark correct and incorrect answers', async () => {
      await polling.quizLiveResults();
    });

    test('Quiz cannot start without a correct answer', async () => {
      await polling.quizWithoutCorrectAnswer();
    });

    test('Quiz results in chat message show the correct answer', async () => {
      await polling.quizResultsOnChat();
    });
  });

  test.describe('Smart Slides', () => {
    test('A/B/C/D/E - One option answer', { tag: '@cluster' }, async () => {
      await polling.oneOptionAnswer();
    });

    test('Multiple Choices - Two question marks', { tag: '@nightly' }, async () => {
      await polling.twoQuestionMarks();
    });

    test('True/False', async () => {
      await polling.trueFalse();
    });

    test('Yes/No', { tag: '@nightly' }, async () => {
      await polling.yesNo();
    });

    test('Type Response', async () => {
      await polling.typeResponse();
    });

    test('Parenthetical question preserved - lettered poll - issue 25320', async () => {
      await polling.parentheticalQuestionLetterPoll();
    });

    test('Parenthetical question preserved - typed response - issue 25320', { tag: '@nightly' }, async () => {
      await polling.parentheticalQuestionTypedResponse();
    });

    test('Footer text is not an answer option - issue 24230', async () => {
      await polling.footerTextNotAnOption();
    });

    test('Answers laid out in a grid', { tag: '@nightly' }, async () => {
      await polling.answersInGrid();
    });

    test('Hiding pools - Poll anywhere in the slide', async () => {
      await polling.pollAnywhereSlide();
    });

    test('Hiding poll - white box', { tag: '@nightly' }, async () => {
      await polling.whiteBox();
    });
  });
});
