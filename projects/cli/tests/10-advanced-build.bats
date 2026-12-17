load helpers

# Copies the hello world example to tests/tmp/<name>
function copyHelloWorld {
  mkdir -p tests/tmp
  rm -rf tests/tmp/$1
  cp -r ../../examples/01-hello-world tests/tmp/$1
  rm -rf tests/tmp/$1/.elm-land tests/tmp/$1/elm-stuff tests/tmp/$1/dist
}

# Sets "app.build" in ./elm-land.json to the given JSON
function setBuildConfig {
  node -e '
    let fs = require("fs")
    let config = JSON.parse(fs.readFileSync("elm-land.json", "utf-8"))
    config.app.build = JSON.parse(process.argv[1])
    fs.writeFileSync("elm-land.json", JSON.stringify(config, null, 2))
  ' "$1"
}

# An interop file that code-splits two chunks: "lazy" and "onDemand"
function addCodeSplitInterop {
  echo 'export const onReady = () => { import("./lazy.js"); import("./onDemand.js") }' > src/interop.js
  echo 'export const lazy = 1' > src/lazy.js
  echo 'export const onDemand = 2' > src/onDemand.js
}

@test "'elm-land build' output is unchanged when the advanced block is absent or has nothing to do" {
  copyHelloWorld advanced-absent
  cd tests/tmp/advanced-absent

  run elm-land build
  expectToPass
  cp dist/index.html index.before.html

  setBuildConfig '{ "advanced": { "modulepreload": {} } }'
  run elm-land build
  expectToPass

  run cmp index.before.html dist/index.html
  expectToPass
  expectFileDoesNotExist dist/shell.html

  cd ../../..
}

@test "'elm-land build' adds modulepreload hints for code-split chunks" {
  copyHelloWorld advanced-modulepreload
  cd tests/tmp/advanced-modulepreload
  addCodeSplitInterop
  setBuildConfig '{ "advanced": { "modulepreload": { "exclude": ["^onDemand-"] } } }'

  run elm-land build
  expectToPass
  expectOutputContains "modulepreload: 1 chunk"

  expectFileContains dist/index.html '<link rel="modulepreload" crossorigin href="/assets/lazy-'
  run grep -c 'rel="modulepreload"' dist/index.html
  [ "$output" = "1" ]
  run grep -q 'modulepreload.*onDemand-' dist/index.html
  expectToFail

  cd ../../..
}

@test "'elm-land build' names the broken key in app.build.advanced" {
  copyHelloWorld advanced-invalid
  cd tests/tmp/advanced-invalid
  setBuildConfig '{ "advanced": { "prerender": { "routes": "/", "criticalCss": "yes" } } }'

  run elm-land build
  expectToFail
  expectOutputContains "app.build.advanced.prerender.routes"
  expectOutputContains "app.build.advanced.prerender.criticalCss"

  cd ../../..
}

@test "'elm-land build' explains how to install puppeteer for prerender" {
  copyHelloWorld advanced-no-puppeteer
  cd tests/tmp/advanced-no-puppeteer
  if node -e 'require.resolve("puppeteer")' 2>/dev/null; then
    cd ../../..
    skip "puppeteer is installed"
  fi
  setBuildConfig '{ "advanced": { "prerender": { "routes": ["/"] } } }'

  run elm-land build
  expectToFail
  expectOutputContains "npm install --save-dev puppeteer"

  cd ../../..
}

@test "'elm-land build' prerenders routes into dist" {
  if ! node -e 'require.resolve("puppeteer")' 2>/dev/null; then
    skip "puppeteer is not installed"
  fi
  copyHelloWorld advanced-prerender
  cd tests/tmp/advanced-prerender
  setBuildConfig '{ "advanced": { "prerender": { "routes": ["/", "/about"] } } }'

  run elm-land build
  expectToPass

  expectFileContains dist/index.html '<body>Hello, world!</body>'
  expectFileExists dist/about/index.html
  expectFileExists dist/shell.html
  run grep -c 'Hello, world!' dist/shell.html
  [ "$output" = "0" ]

  cd ../../..
}

@test "cleanup" {
  cleanupTmpFolder
}
