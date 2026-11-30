# DevKit
The devkit module is part of Webhare but not activated inside a docker container (WEBHARE_IN_DOCKER) unless WEBHARE_ENABLE_DEVKIT is set. Devkit containers created with `wh devkit:container` set WEBHARE_ENABLE_DEVKIT themselves.

(this behavior is currently hardcoded based on the module's name)
