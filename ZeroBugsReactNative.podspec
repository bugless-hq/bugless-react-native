require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |spec|
  spec.name = 'ZeroBugsReactNative'
  spec.version = package['version']
  spec.summary = 'Native trigger and preference adapter for ZeroBugs React Native'
  spec.homepage = 'https://github.com/bugless-hq/0bugs-react-native'
  spec.author = 'ZeroBugs'
  spec.license = { :type => 'MIT', :file => 'LICENSE' }
  spec.source = { :git => 'https://github.com/bugless-hq/0bugs-react-native.git', :tag => "v#{spec.version}" }
  spec.platforms = { :ios => '15.1' }
  spec.source_files = 'ios/**/*.{h,m}'
  spec.frameworks = 'CoreMotion', 'UIKit', 'QuartzCore'
  spec.dependency 'React-Core'
end
