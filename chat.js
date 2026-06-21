'use strict';
// Windows에서 UTF-8 출력 보장
if (process.platform === 'win32') {
  process.stdout.write('\x1b[?1049l'); // 터미널 초기화 방지
  try { require('child_process').execSync('chcp 65001', { stdio: 'ignore' }); } catch {}
}

const http = require('http');
const readline = require('readline');
const chalk = require('chalk');
const ora = require('ora');

const MODEL = 'qwen3.5:9b';
const OLLAMA_HOST = 'localhost';
const OLLAMA_PORT = 11434;

const SYSTEM_PROMPT = '당신은 친절하고 유능한 AI 어시스턴트입니다. 한국어로 대화해주세요.';

const conversationHistory = [];

function ollamaStream(messages) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: MODEL,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
      stream: true,
    });

    const options = {
      hostname: OLLAMA_HOST,
      port: OLLAMA_PORT,
      path: '/api/chat',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    let fullContent = '';
    let inThinkBlock = false;
    let thinkBuffer = '';
    let thinkPrinted = false;

    const req = http.request(options, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }

      let buffer = '';

      res.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\n');
        buffer = lines.pop(); // 마지막 불완전한 줄 보관

        for (const line of lines) {
          if (!line.trim()) continue;
          let json;
          try { json = JSON.parse(line); } catch { continue; }

          const token = json?.message?.content ?? '';
          if (!token) continue;

          // <think> 블록 처리
          let remaining = token;
          while (remaining.length > 0) {
            if (!inThinkBlock) {
              const thinkStart = remaining.indexOf('<think>');
              if (thinkStart === -1) {
                // 일반 텍스트
                process.stdout.write(chalk.greenBright(remaining));
                fullContent += remaining;
                remaining = '';
              } else {
                // <think> 이전 텍스트 출력
                const before = remaining.slice(0, thinkStart);
                if (before) {
                  process.stdout.write(chalk.greenBright(before));
                  fullContent += before;
                }
                inThinkBlock = true;
                remaining = remaining.slice(thinkStart + 7);
                if (!thinkPrinted) {
                  process.stdout.write(chalk.gray('\n  [생각 중...]'));
                  thinkPrinted = true;
                }
              }
            } else {
              const thinkEnd = remaining.indexOf('</think>');
              if (thinkEnd === -1) {
                thinkBuffer += remaining;
                remaining = '';
              } else {
                thinkBuffer += remaining.slice(0, thinkEnd);
                inThinkBlock = false;
                remaining = remaining.slice(thinkEnd + 8);
                process.stdout.write(chalk.gray(' (완료)\n'));
                // 생각 내용은 저장하지 않음 (fullContent에 포함 안 함)
              }
            }
          }
        }
      });

      res.on('end', () => {
        // 남은 버퍼 처리
        if (buffer.trim()) {
          try {
            const json = JSON.parse(buffer);
            const token = json?.message?.content ?? '';
            if (token && !inThinkBlock) {
              process.stdout.write(chalk.greenBright(token));
              fullContent += token;
            }
          } catch {}
        }
        console.log('\n');
        resolve(fullContent.trim());
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function checkOllama() {
  return new Promise((resolve) => {
    const req = http.get(`http://${OLLAMA_HOST}:${OLLAMA_PORT}/api/tags`, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const models = json.models?.map((m) => m.name) ?? [];
          resolve({ ok: true, models });
        } catch {
          resolve({ ok: false, models: [] });
        }
      });
    });
    req.on('error', () => resolve({ ok: false, models: [] }));
  });
}

function printBanner() {
  console.log('');
  console.log(chalk.cyan('╔══════════════════════════════════════════╗'));
  console.log(chalk.cyan('║') + chalk.bold.white('     Ollama 채팅  —  qwen3.5:9b          ') + chalk.cyan('║'));
  console.log(chalk.cyan('╚══════════════════════════════════════════╝'));
  console.log(chalk.gray('  /exit 종료  /clear 초기화  /history 내역  /help 도움말\n'));
}

function printHistory() {
  if (conversationHistory.length === 0) {
    console.log(chalk.gray('\n  대화 내역이 없습니다.\n'));
    return;
  }
  console.log(chalk.gray('\n── 대화 내역 ──────────────────────────────'));
  for (const msg of conversationHistory) {
    const label = msg.role === 'user' ? chalk.blueBright('나 ') : chalk.greenBright('AI');
    const preview = msg.content.length > 100 ? msg.content.slice(0, 100) + '…' : msg.content;
    console.log(`  ${label}: ${chalk.white(preview)}`);
  }
  console.log(chalk.gray('────────────────────────────────────────────\n'));
}

async function main() {
  const spinner = ora({ text: 'Ollama 서버에 연결 중...', color: 'cyan' }).start();
  const { ok, models } = await checkOllama();

  if (!ok) {
    spinner.fail(chalk.red('Ollama 서버에 연결할 수 없습니다.\n  → 먼저 "ollama serve" 명령으로 서버를 시작하세요.'));
    process.exit(1);
  }

  if (!models.includes(MODEL)) {
    spinner.warn(chalk.yellow(`${MODEL} 모델을 찾을 수 없습니다.\n  사용 가능한 모델: ${models.join(', ')}`));
  } else {
    spinner.succeed(chalk.green(`연결 완료  |  모델: ${MODEL}`));
  }

  printBanner();

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  });

  const prompt = () => process.stdout.write(chalk.blueBright('\n나: '));

  prompt();

  let inputBuffer = '';

  process.stdin.setEncoding('utf8');

  rl.on('line', async (input) => {
    const userInput = input.trim();

    if (!userInput) { prompt(); return; }

    switch (userInput) {
      case '/exit':
      case '/quit':
        console.log(chalk.cyan('\n대화를 종료합니다. 안녕히 계세요!\n'));
        process.exit(0);

      case '/clear':
        conversationHistory.length = 0;
        console.log(chalk.yellow('\n  대화 기록이 초기화되었습니다.\n'));
        prompt();
        return;

      case '/history':
        printHistory();
        prompt();
        return;

      case '/help':
        console.log(chalk.yellow('\n  /exit    — 프로그램 종료'));
        console.log(chalk.yellow('  /clear   — 대화 기록 초기화'));
        console.log(chalk.yellow('  /history — 대화 내역 표시'));
        console.log(chalk.yellow('  /help    — 도움말\n'));
        prompt();
        return;
    }

    conversationHistory.push({ role: 'user', content: userInput });
    process.stdout.write(chalk.greenBright('\nAI: '));

    try {
      const reply = await ollamaStream(conversationHistory);
      if (reply) conversationHistory.push({ role: 'assistant', content: reply });
    } catch (err) {
      console.error(chalk.red(`\n  오류: ${err.message}\n`));
      conversationHistory.pop();
    }

    prompt();
  });

  rl.on('close', () => process.exit(0));
}

main().catch((err) => {
  console.error(chalk.red('치명적 오류:'), err);
  process.exit(1);
});
