# Adds the checks to the Xcode project on the build machine only: the project that is shipped never holds them.
#   AppUITests    taps through the app on a simulated iPhone
#   HealthChecks  runs inside the app, where Apple Health can be read, and draws the widget
# It also lets the simulator's app reach the made-up home server over plain http, and write a weight to be read back.
require 'xcodeproj'
root = File.expand_path('../App', __dir__)
project = Xcodeproj::Project.open("#{root}/App.xcodeproj")
app = project.targets.find { |t| t.name == 'App' }

def bundle(project, app, name, kind, files)
  t = project.new_target(kind, name, :ios, '16.0')
  group = project.main_group.new_group(name)
  files.each { |f| t.source_build_phase.add_file_reference(group.new_file(f)) }
  t.add_dependency(app)
  t.build_configurations.each do |c|
    c.build_settings.merge!('PRODUCT_BUNDLE_IDENTIFIER' => "com.caulfieldengineering.calorietracker.#{name.downcase}", 'GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0', 'PRODUCT_NAME' => name)
    yield c.build_settings
  end
  t
end

# The widget's own file, without the line that makes it a program of its own.
File.write("#{root}/HealthChecks/Widget.swift", File.read("#{root}/CalorieWidget/CalorieWidget.swift").sub("@main\n", ''))
ui = bundle(project, app, 'AppUITests', :ui_test_bundle, ["#{root}/AppUITests/AppUITests.swift"]) { |s| s['TEST_TARGET_NAME'] = 'App' }
inside = bundle(project, app, 'HealthChecks', :unit_test_bundle, ["#{root}/HealthChecks/HealthChecks.swift", "#{root}/HealthChecks/Widget.swift", "#{root}/CalorieWidget/WidgetLook.swift"]) do |s|
  s['IPHONEOS_DEPLOYMENT_TARGET'] = '17.0' # the widget's
  s['TEST_HOST'] = '$(BUILT_PRODUCTS_DIR)/App.app/App'
  s['BUNDLE_LOADER'] = '$(TEST_HOST)'
end
project.save

scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
[ui, inside].each { |t| scheme.add_test_target(t) }
scheme.save_as(project.path, 'Checks', true)

plist = "#{root}/App/Info.plist"
info = Xcodeproj::Plist.read_from_path(plist)
info['NSAppTransportSecurity'] = { 'NSAllowsLocalNetworking' => true }
Xcodeproj::Plist.write_to_path(info, plist)

plugin = "#{root}/App/HealthPlugin.swift"
code = File.read(plugin)
line = 'var writeTypes = Set<HKSampleType>()'
abort 'the line to change is gone' unless code.include?(line)
File.write(plugin, code.sub(line, 'var writeTypes: Set<HKSampleType> = [HKQuantityType(.bodyMass)]'))
