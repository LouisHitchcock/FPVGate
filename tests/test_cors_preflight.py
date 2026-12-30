"""Browser CORS and Private Network Access preflights on /api/* must return 204."""
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

HARNESS = r'''
#include <cassert>
#include <cstdint>
#include <string>

enum WebRequestMethod {
    HTTP_GET = 1,
    HTTP_POST = 2,
    HTTP_OPTIONS = 64,
};

struct String : std::string {
    using std::string::string;
    String(const std::string& s) : std::string(s) {}
    String(int n) : std::string(std::to_string(n)) {}
    String(unsigned int n) : std::string(std::to_string(n)) {}
    bool startsWith(const char* prefix) const { return rfind(prefix, 0) == 0; }
    bool endsWith(const char* suffix) const {
        std::string s(suffix);
        return size() >= s.size() && compare(size() - s.size(), s.size(), s) == 0;
    }
};

#define F(x) (x)

struct AsyncWebServerResponse {
    int status = 0;
    void addHeader(const char*, const char*) {}
};

struct AsyncWebServerRequest {
    int reqMethod = HTTP_GET;
    String reqUrl = "/api/rh/node";
    int sentStatus = 0;
    AsyncWebServerResponse resp;

    int method() const { return reqMethod; }
    String url() const { return reqUrl; }
    uint8_t args() const { return 0; }
    String argName(uint8_t) const { return ""; }
    String arg(uint8_t) const { return ""; }
    void send(int code) { sentStatus = code; }
    AsyncWebServerResponse* beginResponse(int code, const char*, const String&) {
        resp.status = code;
        return &resp;
    }
    void send(AsyncWebServerResponse* r) { sentStatus = r->status; }
};

static bool forceCaptiveRedirect = false;
static bool captivePortal(AsyncWebServerRequest* request) {
    if (forceCaptiveRedirect) {
        request->send(302);
        return true;
    }
    return false;
}

__HANDLE_NOT_FOUND__

int main() {
    // 1. OPTIONS preflight on /api/rh/node returns 204 even when AP captive portal is active.
    forceCaptiveRedirect = true;
    AsyncWebServerRequest optReq;
    optReq.reqMethod = HTTP_OPTIONS;
    optReq.reqUrl = "/api/rh/node";
    handleNotFound(&optReq);
    assert(optReq.sentStatus == 204);

    // 2. Unknown GET still triggers captive portal when active, or 404 otherwise.
    AsyncWebServerRequest captiveGet;
    captiveGet.reqMethod = HTTP_GET;
    captiveGet.reqUrl = "/generate_204";
    handleNotFound(&captiveGet);
    assert(captiveGet.sentStatus == 302);

    forceCaptiveRedirect = false;
    AsyncWebServerRequest missingPost;
    missingPost.reqMethod = HTTP_POST;
    missingPost.reqUrl = "/api/unknown";
    handleNotFound(&missingPost);
    assert(missingPost.sentStatus == 404);
    return 0;
}
'''


class CorsPreflightTests(unittest.TestCase):
    def test_default_headers_include_cors_and_private_network_access(self):
        source = (ROOT / 'lib/WEBSERVER/webserver.cpp').read_text(encoding='utf-8')
        self.assertIn('DefaultHeaders::Instance().addHeader("Access-Control-Allow-Origin", "*");', source)
        self.assertIn('DefaultHeaders::Instance().addHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");', source)
        self.assertIn('DefaultHeaders::Instance().addHeader("Access-Control-Allow-Headers", "*");', source)
        self.assertIn('DefaultHeaders::Instance().addHeader("Access-Control-Allow-Private-Network", "true");', source)
        self.assertIn('if (request->method() == HTTP_OPTIONS) {', source)

        # Verify middleware handles OPTIONS / with 204 before fileRequest checks and next().
        mw_block_match = re.search(
            r'server\.addMiddleware\(\[[^\]]*\]\([^{]*\)\s*\{(.*?)\n    \}\);',
            source,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(mw_block_match, 'server.addMiddleware block not found in webserver.cpp')
        mw_body = mw_block_match.group(1)

        mw_options_match = re.search(
            r'if\s*\(request->method\(\)\s*==\s*HTTP_OPTIONS\)\s*\{\s*request->send\(204\);\s*return;\s*\}',
            mw_body,
        )
        self.assertIsNotNone(mw_options_match, 'Early HTTP_OPTIONS 204-and-return block missing from middleware')
        self.assertLess(mw_options_match.end(), mw_body.index('const bool fileRequest ='))
        self.assertLess(mw_options_match.end(), mw_body.index('next();'))

    def test_handle_not_found_answers_options_preflight_with_204(self):
        source = (ROOT / 'lib/WEBSERVER/webserver.cpp').read_text(encoding='utf-8')
        match = re.search(
            r'static void handleNotFound\(AsyncWebServerRequest \*request\)\s*\{.*?\n\}',
            source,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(match, 'handleNotFound function not found in webserver.cpp')

        compiler = shutil.which('g++') or 'C:/Strawberry/c/bin/g++.exe'
        with tempfile.TemporaryDirectory(prefix='fpvgate-cors-') as tmp:
            directory = Path(tmp)
            cpp_file = directory / 'cors_test.cpp'
            exe_file = directory / 'cors_test.exe'
            cpp_file.write_text(HARNESS.replace('__HANDLE_NOT_FOUND__', match.group(0)), encoding='utf-8')
            compile_res = subprocess.run(
                [compiler, '-std=c++17', str(cpp_file), '-o', str(exe_file)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(compile_res.returncode, 0, compile_res.stderr)
            run_res = subprocess.run([str(exe_file)], capture_output=True, text=True)
            self.assertEqual(run_res.returncode, 0, run_res.stderr)


if __name__ == '__main__':
    unittest.main()
