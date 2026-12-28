#!/bin/bash

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

# To reduce interference when sharing a wh tree, isolate currentinstall (multiple WHs will write to it) and isolate node_modules (mac&linux require different binaries)
#
# Put /var/tmp and /var/lib/containers on (anonymous, removed by --rm) volumes so they aren't on the container's own
# overlay root filesystem. 'wh builddocker' runs podman inside this container, and since podman 6 buildah mounts an
# overlay over the build context with its upperdir in /var/tmp. An overlay upperdir can't be on another overlay
# filesystem, so that fails with 'mount overlay: ... invalid argument'

podman run \
  --rm \
  --privileged \
  -ti \
  -v "$(pwd)/../..":/opt/wh \
  -v "devcontainer-currentinstall":/opt/wh/whtree/currentinstall \
  -v "devcontainer-node_modules":/opt/wh/whtree/node_modules \
  -v /var/tmp \
  -v /var/lib/containers \
  localhost/webhare/platform:devcontainer \
  "$@"
