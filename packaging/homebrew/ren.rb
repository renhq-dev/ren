cask "ren" do
  version "0.7.0"
  sha256 "0000000000000000000000000000000000000000000000000000000000000000"

  url "https://github.com/renhq-dev/ren/releases/download/v#{version}/ren_#{version}_aarch64.dmg"
  name "ren"
  desc "Workspace for AI coding agents"
  homepage "https://renhq.dev/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: ">= :sonoma"

  app "ren.app"

  zap trash: [
    "~/Library/Application Support/dev.renhq.ren",
    "~/Library/Caches/dev.renhq.ren",
    "~/Library/HTTPStorages/dev.renhq.ren",
    "~/Library/Preferences/dev.renhq.ren.plist",
    "~/Library/Saved Application State/dev.renhq.ren.savedState",
    "~/Library/WebKit/dev.renhq.ren",
  ]

  caveats <<~EOS
    Open ren to connect to an existing host using its HTTPS address.
    To run agents on this Mac, install Node 22.18 or later and run these commands.
      npm install --global renhq
      ren service install
  EOS
end
