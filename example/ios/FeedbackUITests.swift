import XCTest

final class FeedbackUITests: XCTestCase {
    func testSuccess() {
        let app = startReport(category: "bug", capture: "selector")
        let description = app.textViews["report-description"]
        let send = app.buttons["report-send"]
        XCTAssertFalse(send.isEnabled)
        description.tap()
        description.typeText("Synthetic feedback")
        capture("populated-form", in: app)
        send.tap()
        XCTAssertTrue(app.staticTexts["Report submitted"].waitForExistence(timeout: 15))
        capture("success", in: app)
        app.buttons["report-understood"].tap()
        XCTAssertTrue(app.buttons["open-feedback"].waitForExistence(timeout: 10))
    }

    func testFailureAndRetry() {
        let app = startReport(category: "bug", capture: nil)
        let description = app.textViews["report-description"]
        let email = app.textFields["report-email"]
        let send = app.buttons["report-send"]
        email.tap()
        email.typeText("feedback@example.test")
        description.tap()
        let draft = "Simulate rejection"
        description.typeText(draft)
        send.tap()
        let alert = app.alerts["Couldn’t send the report"]
        XCTAssertTrue(alert.waitForExistence(timeout: 15))
        capture("failure", in: app)
        alert.buttons["OK"].tap()
        XCTAssertEqual(description.value as? String, draft)
        XCTAssertEqual(email.value as? String, "feedback@example.test")
        XCTAssertTrue(send.isEnabled)
        capture("retained", in: app)
        send.tap()
        XCTAssertTrue(app.staticTexts["Report submitted"].waitForExistence(timeout: 15))
        app.buttons["report-understood"].tap()
        XCTAssertTrue(app.buttons["open-feedback"].waitForExistence(timeout: 10))
    }

    private func startReport(category: String, capture name: String?) -> XCUIApplication {
        let app = XCUIApplication()
        app.launch()
        let open = app.buttons["open-feedback"]
        XCTAssertTrue(open.waitForExistence(timeout: 20))
        open.tap()
        let choice = app.buttons["report-type-\(category)"]
        XCTAssertTrue(choice.waitForExistence(timeout: 15))
        if let name { capture(name, in: app) }
        choice.tap()
        XCTAssertTrue(app.textViews["report-description"].waitForExistence(timeout: 15))
        return app
    }

    private func capture(_ name: String, in app: XCUIApplication) {
        sleep(1)
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "rn-\(name)"
        attachment.lifetime = .keepAlways
        add(attachment)
        sleep(2)
    }
}
