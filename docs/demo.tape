# Records docs/demo.gif with VHS (https://github.com/charmbracelet/vhs):
#   brew install vhs && vhs docs/demo.tape
Output docs/demo.gif
Set FontSize 16
Set Width 1200
Set Height 720
Set Theme "Catppuccin Mocha"
Set TypingSpeed 40ms

Type "patterncraft search hata yönetimi" Enter
Sleep 2s
Type "patterncraft add dotnet-result-problemdetails --into ./src/Demo.Api/Errors --no-llm --dry-run" Enter
Sleep 4s
Type "patterncraft add 'retry http client' --into ./src/Demo.Infrastructure/Http --yes" Enter
Sleep 20s
Type "patterncraft rollback --root ." Enter
Sleep 2s
