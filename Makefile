.PHONY: help build package install bump release

help:
	@echo 'make build      Build the renderer and Electron entry points'
	@echo 'make package    Build the unsigned app in dist/'
	@echo 'make install    Build and install (INSTALL_DIR=/Applications)'
	@echo 'make bump       Prepare a version change (BUMP=patch, minor or major)'
	@echo 'make release REV=<full commit>   Test and package a local DMG (see README.md)'

build:
	npm run build

package:
	npm run dist

INSTALL_DIR ?= /Applications
export BUMP REV RELEASE_DIR INSTALL_DIR

bump release:
	node scripts/release.ts $@

install:
	node scripts/install.ts
