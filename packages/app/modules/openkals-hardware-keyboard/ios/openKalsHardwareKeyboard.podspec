require 'json'

Pod::Spec.new do |s|
  s.name           = 'openKalsHardwareKeyboard'
  s.version        = '0.1.0'
  s.summary        = 'Hardware keyboard shortcuts for openKals'
  s.description    = 'Hardware keyboard shortcuts for openKals'
  s.license        = 'Custom'
  s.author         = 'openKals'
  s.homepage       = 'https://openkals.sh'
  s.platforms      = { :ios => '13.4' }
  s.swift_version  = '5.4'
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,swift}"
end
