// Builds whisper-cli and whisper-server for macOS and Linux as self-contained binaries. Needs cmake.
// Run once after `pnpm install`, before packaging.
import { execFileSync } from 'child_process'
import { readFileSync, writeFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const isMac = process.platform === 'darwin'
if (!isMac && process.platform !== 'linux') process.exit(0)

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules/nodejs-whisper/cpp/whisper.cpp')
const build = path.join(source, 'build')
const run = (...args) => execFileSync('cmake', args, { stdio: 'inherit' })

// whisper.cpp 1.7.5 runs its encoder, nearly all of the cost, three times per phrase when
// detecting the language: to detect, to transcribe, and again to report the probabilities.
// These edits reuse the first run. The build stops if the source no longer matches.
function patch(file, edits) {
  const target = path.join(source, file)
  let text = readFileSync(target, 'utf8')
  for (const [before, after] of edits) {
    if (text.includes(after)) continue
    if (text.split(before).length !== 2) throw new Error(`Cannot patch ${file}: source changed`)
    text = text.replace(before, () => after)
  }
  writeFileSync(target, text)
}

patch('include/whisper.h', [[
  '    WHISPER_API int whisper_full_lang_id(struct whisper_context * ctx);',
  `    // Language probabilities from the last auto-detection, or nullptr if the language was given
    WHISPER_API const float * whisper_full_lang_probs(struct whisper_context * ctx);
    WHISPER_API int whisper_full_lang_id(struct whisper_context * ctx);`,
]])
patch('src/whisper.cpp', [
  [
    '    int32_t exp_n_audio_ctx = 0; // 0 - use default\n',
    `    int32_t exp_n_audio_ctx = 0; // 0 - use default

    std::vector<float> lang_probs; // from auto-detection
    bool encoded_start = false;    // detection already encoded the start of the audio
`,
  ],
  [
    `    // auto-detect language if not specified
    if (params.language == nullptr`,
    `    state->lang_probs.clear();
    state->encoded_start = false;

    // auto-detect language if not specified
    if (params.language == nullptr`,
  ],
  [
    '        state->lang_id = lang_id;\n        params.language = whisper_lang_str(lang_id);\n',
    `        state->lang_id = lang_id;
        state->lang_probs = probs;
        state->encoded_start = params.audio_ctx == 0;
        params.language = whisper_lang_str(lang_id);
`,
  ],
  [
    '        if (!whisper_encode_internal(*ctx, *state, seek, params.n_threads, params.abort_callback, params.abort_callback_user_data)) {',
    `        const bool reuse_encoding = state->encoded_start && seek == 0;
        state->encoded_start = false;
        if (!reuse_encoding && !whisper_encode_internal(*ctx, *state, seek, params.n_threads, params.abort_callback, params.abort_callback_user_data)) {`,
  ],
  [
    'int whisper_full_lang_id(struct whisper_context * ctx) {',
    `const float * whisper_full_lang_probs(struct whisper_context * ctx) {
    return ctx->state->lang_probs.empty() ? nullptr : ctx->state->lang_probs.data();
}

int whisper_full_lang_id(struct whisper_context * ctx) {`,
  ],
])
patch('examples/server/server.cpp', [[
  '            const auto detected_lang_id = whisper_lang_auto_detect(ctx, 0, params.n_threads, lang_probs.data());',
  `            const auto detected_lang_id = whisper_full_lang_id(ctx);
            if (const float * probs = whisper_full_lang_probs(ctx)) {
                std::copy(probs, probs + lang_probs.size(), lang_probs.begin());
            } else {
                lang_probs[detected_lang_id] = 1.0f;
            }`,
]])

run('-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF',
  '-DGGML_OPENMP=OFF', '-DGGML_NATIVE=OFF', '-DWHISPER_BUILD_TESTS=OFF',
  ...(isMac
    ? ['-DGGML_METAL_EMBED_LIBRARY=ON', '-DCMAKE_OSX_DEPLOYMENT_TARGET=13.3', '-DCMAKE_OSX_ARCHITECTURES=arm64']
    : ['-DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++ -static-libgcc']))
run('--build', build, '--target', 'whisper-cli', 'whisper-server', '-j', '8')
