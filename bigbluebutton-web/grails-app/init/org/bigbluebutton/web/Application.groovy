package org.bigbluebutton.web

import grails.boot.GrailsApp
import grails.boot.config.GrailsAutoConfiguration

class Application extends GrailsAutoConfiguration {
    static void main(String[] args) {
        try {
            GrailsApp.run(Application, args)
        } catch (Throwable t) {
            // Spring has logged why the start failed, unless it failed before Spring could log
            // (a missing class, for example). Exit, so that the failure shows and systemd
            // starts bbb-web again: threads that some services start are not daemon threads, and
            // they would keep the JVM running with nothing listening.
            System.err.println("bbb-web did not start: ${t}")
            System.exit(1)
        }
    }
}