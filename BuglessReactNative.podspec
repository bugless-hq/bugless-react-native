require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |spec|
  spec.name = 'BuglessReactNative'
  spec.version = package['version']
  spec.summary = 'Native trigger and preference adapter for Bugless React Native'
  spec.homepage = 'https://github.com/bugless-hq/bugless-react-native'
  spec.author = 'Bugless'
  spec.license = { :type => 'MIT', :file => 'LICENSE' }
  spec.source = { :git => 'https://github.com/bugless-hq/bugless-react-native.git', :tag => "v#{spec.version}" }
  spec.platforms = { :ios => '15.1' }
  spec.source_files = 'ios/**/*.{h,m}'
  spec.frameworks = 'CoreMotion', 'UIKit', 'QuartzCore'
  spec.dependency 'React-Core'
end
