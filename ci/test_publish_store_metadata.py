#!/usr/bin/env python3
from __future__ import annotations

import base64
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import publish_store_metadata as metadata

BASE = metadata.APP_STORE_CONNECT_BASE


def localization(identifier: str, locale: str, **attributes) -> dict:
    return {"id": identifier, "attributes": {"locale": locale, **attributes}}


class StoreMetadataTests(unittest.TestCase):
    def write_files(self, root: Path, files: dict[str, str]) -> None:
        for relative, text in files.items():
            path = root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text + "\n", encoding="utf-8")

    def test_accepts_the_key_as_pem_or_base64(self) -> None:
        pem = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----"
        self.assertEqual(metadata.private_key_text(pem), pem)
        self.assertEqual(metadata.private_key_text(base64.b64encode(pem.encode()).decode()), pem)

    def test_reads_only_the_fields_a_language_sets(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.write_files(root, {"ko/subtitle.txt": "알림을 가볍게", "en-GB/keywords.txt": "spam,focus"})
            self.assertEqual(
                metadata.read_locale_files(root),
                {"en-GB": {"keywords.txt": "spam,focus"}, "ko": {"subtitle.txt": "알림을 가볍게"}},
            )
        self.assertEqual(metadata.read_locale_files(Path("/nonexistent")), {})

    def test_validation_catches_limits_urls_and_spaced_keywords(self) -> None:
        problems = metadata.validate({
            "en-US": {
                "subtitle.txt": "x" * 31,
                "support_url.txt": "http://kaketa.jp",
                "keywords.txt": "spam, focus",
            }
        })
        self.assertEqual(len(problems), 3)
        self.assertEqual(metadata.validate({"ko": {"name.txt": "Kaketa", "keywords.txt": "스팸,집중 모드"}}), [])

    def test_plans_only_changed_fields_and_new_languages(self) -> None:
        current = {"en-US": localization("loc-1", "en-US", keywords="spam,focus", description="Old")}
        desired = {
            "en-US": {"keywords.txt": "spam,focus", "description.txt": "New"},
            "ko": {"keywords.txt": "스팸"},
        }
        changes = metadata.plan_changes(desired, current, metadata.VERSION_FIELDS)
        self.assertEqual(
            [(locale, attributes, existing and existing["id"]) for locale, attributes, existing in changes],
            [("en-US", {"description": "New"}, "loc-1"), ("ko", {"keywords": "스팸"}, None)],
        )

    def test_push_updates_existing_and_creates_missing_localizations(self) -> None:
        version = {"id": "ver-1", "attributes": {"versionString": "0.2", "appVersionState": "PREPARE_FOR_SUBMISSION"}}
        live = {"id": "ver-0", "attributes": {"versionString": "0.1", "appVersionState": "READY_FOR_DISTRIBUTION"}}
        responses = {
            f"{BASE}/apps/app-1/appStoreVersions?filter%5Bplatform%5D=IOS&limit=50": {"data": [version, live]},
            f"{BASE}/appStoreVersions/ver-1/appStoreVersionLocalizations?limit=200": {
                "data": [localization("loc-en", "en-US", whatsNew="Old")]
            },
            f"{BASE}/apps/app-1/appInfos": {"data": [
                {"id": "info-live", "attributes": {"appStoreState": "READY_FOR_DISTRIBUTION"}},
                {"id": "info-next", "attributes": {"appStoreState": "PREPARE_FOR_SUBMISSION"}},
            ]},
            f"{BASE}/appInfos/info-next/appInfoLocalizations?limit=200": {"data": []},
        }
        writes = []

        def fake_request(url, *, token, method="GET", payload=None):
            if method == "GET":
                return responses[url]
            writes.append((method, url, payload))
            return {}

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.write_files(root, {"en-US/whats_new.txt": "New", "ko/subtitle.txt": "알림을 가볍게"})
            with patch.object(metadata, "request_json", side_effect=fake_request):
                metadata.push("token", "app-1", root, None, dry_run=False)

        self.assertEqual(writes[0][:2], ("PATCH", f"{BASE}/appStoreVersionLocalizations/loc-en"))
        self.assertEqual(writes[0][2]["data"]["attributes"], {"whatsNew": "New"})
        self.assertEqual(writes[1][:2], ("POST", f"{BASE}/appInfoLocalizations"))
        self.assertEqual(writes[1][2]["data"]["attributes"], {"locale": "ko", "subtitle": "알림을 가볍게"})
        self.assertEqual(writes[1][2]["data"]["relationships"]["appInfo"]["data"]["id"], "info-next")
        self.assertEqual(len(writes), 2)

    def test_dry_run_writes_nothing(self) -> None:
        version = {"id": "ver-1", "attributes": {"versionString": "0.2", "appStoreState": "PREPARE_FOR_SUBMISSION"}}
        responses = {
            f"{BASE}/apps/app-1/appStoreVersions?filter%5Bplatform%5D=IOS&limit=50": {"data": [version]},
            f"{BASE}/appStoreVersions/ver-1/appStoreVersionLocalizations?limit=200": {"data": []},
        }

        def fake_request(url, *, token, method="GET", payload=None):
            self.assertEqual(method, "GET")
            return responses[url]

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.write_files(root, {"ko/keywords.txt": "스팸"})
            with patch.object(metadata, "request_json", side_effect=fake_request):
                metadata.push("token", "app-1", root, None, dry_run=True)

    def fake_store(self, *, open_submissions=(), attached=None):
        calls = []
        version = {"id": "v1", "attributes": {"versionString": "0.5.6", "appVersionState": "DEVELOPER_REJECTED"}}
        build = {"id": "b9", "attributes": {"version": "57", "processingState": "VALID", "expired": False}}

        def fake_request(url, *, token, method="GET", payload=None):
            calls.append((method, url.replace(BASE, ""), payload))
            path = url.replace(BASE, "").split("?")[0]
            if path == "/apps/app/appStoreVersions":
                return {"data": [version]}
            if path == "/builds":
                return {"data": [{"id": "b0", "attributes": {"processingState": "PROCESSING"}}, build]}
            if path == "/appStoreVersions/v1/build":
                return {"data": attached}
            if path == "/reviewSubmissions" and method == "GET":
                return {"data": list(open_submissions)}
            if path == "/reviewSubmissions" and method == "POST":
                return {"data": {"id": "s1", "attributes": {"state": "READY_FOR_REVIEW"}}}
            if path.endswith("/items"):
                return {"data": []}
            if path == "/reviewSubmissions/s1" and method == "PATCH":
                return {"data": {"id": "s1", "attributes": {"state": "WAITING_FOR_REVIEW"}}}
            return {"data": {}}

        return calls, fake_request

    def test_submit_renames_attaches_the_processed_build_and_submits(self) -> None:
        calls, fake_request = self.fake_store()
        with patch.object(metadata, "request_json", side_effect=fake_request):
            metadata.submit(lambda: "token", "app", "0.5.7", dry_run=False, wait_minutes=0)
        changes = [(method, url.split("?")[0], payload["data"]) for method, url, payload in calls if method != "GET"]
        self.assertEqual(changes[0], ("PATCH", "/appStoreVersions/v1", {"type": "appStoreVersions", "id": "v1", "attributes": {"versionString": "0.5.7"}}))
        self.assertEqual(changes[1], ("PATCH", "/appStoreVersions/v1/relationships/build", {"type": "builds", "id": "b9"}))
        self.assertEqual(changes[2][:2], ("POST", "/reviewSubmissions"))
        self.assertEqual(changes[3][:2], ("POST", "/reviewSubmissionItems"))
        self.assertEqual(changes[3][2]["relationships"]["appStoreVersion"]["data"]["id"], "v1")
        self.assertEqual(changes[4], ("PATCH", "/reviewSubmissions/s1", {"type": "reviewSubmissions", "id": "s1", "attributes": {"submitted": True}}))
        builds_query = next(url for method, url, _ in calls if url.startswith("/builds"))
        self.assertIn("filter%5BpreReleaseVersion.version%5D=0.5.7", builds_query)

    def test_submit_dry_run_changes_nothing(self) -> None:
        calls, fake_request = self.fake_store()
        with patch.object(metadata, "request_json", side_effect=fake_request):
            metadata.submit(lambda: "token", "app", "0.5.7", dry_run=True, wait_minutes=0)
        self.assertEqual([method for method, _, _ in calls if method != "GET"], [])

    def test_submit_reuses_an_open_submission(self) -> None:
        calls, fake_request = self.fake_store(open_submissions=[{"id": "s1"}], attached={"id": "b9"})
        with patch.object(metadata, "request_json", side_effect=fake_request):
            metadata.submit(lambda: "token", "app", "0.5.7", dry_run=False, wait_minutes=0)
        posts = [url for method, url, _ in calls if method == "POST"]
        self.assertEqual(posts, ["/reviewSubmissionItems"])
        self.assertNotIn(("PATCH", "/appStoreVersions/v1/relationships/build"), [(m, u) for m, u, _ in calls])

    def withdraw(self, states, *, dry_run=False):
        calls = []
        remaining = [{"id": f"s{index}", "attributes": {"state": state}} for index, state in enumerate(states)]

        def fake_request(url, *, token, method="GET", payload=None):
            path = url.replace(BASE, "").split("?")[0]
            calls.append((method, path, payload))
            if path == "/reviewSubmissions":
                return {"data": list(remaining)}
            if method == "PATCH":
                remaining.clear()
                return {"data": {}}
            return {"data": [{"id": "v1", "attributes": {"versionString": "0.5.14", "appVersionState": "DEVELOPER_REJECTED"}}]}

        with patch.object(metadata, "request_json", side_effect=fake_request), patch.object(metadata.time, "sleep"):
            metadata.withdraw(lambda: "token", "app", dry_run, wait_minutes=1)
        return [(method, path, payload["data"]) for method, path, payload in calls if method != "GET"]

    def test_withdraw_cancels_the_submission_that_is_waiting(self) -> None:
        self.assertEqual(self.withdraw(["WAITING_FOR_REVIEW"]), [
            ("PATCH", "/reviewSubmissions/s0", {"type": "reviewSubmissions", "id": "s0", "attributes": {"canceled": True}}),
        ])

    def test_withdraw_changes_nothing_on_a_dry_run_or_with_nothing_waiting(self) -> None:
        self.assertEqual(self.withdraw(["WAITING_FOR_REVIEW"], dry_run=True), [])
        self.assertEqual(self.withdraw([]), [])

    def create_version(self, versions, *, dry_run=False):
        calls = []

        def fake_request(url, *, token, method="GET", payload=None):
            calls.append((method, url.replace(BASE, "").split("?")[0], payload))
            if method == "GET":
                return {"data": versions}
            return {"data": {"id": "v2", "attributes": {**payload["data"]["attributes"], "appVersionState": "PREPARE_FOR_SUBMISSION"}}}

        with patch.object(metadata, "request_json", side_effect=fake_request):
            metadata.create("token", "app", "0.5.12", dry_run)
        return [(method, path, payload["data"]) for method, path, payload in calls if method != "GET"]

    def test_create_adds_a_version_released_like_the_newest(self) -> None:
        live = {"id": "v1", "attributes": {"versionString": "0.5.11", "appVersionState": "READY_FOR_DISTRIBUTION", "releaseType": "MANUAL"}}
        self.assertEqual(self.create_version([live], dry_run=True), [])
        [(method, path, data)] = self.create_version([live])
        self.assertEqual((method, path), ("POST", "/appStoreVersions"))
        self.assertEqual(data["attributes"], {"platform": "IOS", "versionString": "0.5.12", "releaseType": "MANUAL"})
        self.assertEqual(data["relationships"]["app"]["data"], {"type": "apps", "id": "app"})

    def test_create_leaves_a_version_being_prepared_alone(self) -> None:
        def draft(number):
            return {"id": "v1", "attributes": {"versionString": number, "appVersionState": "PREPARE_FOR_SUBMISSION"}}

        self.assertEqual(self.create_version([draft("0.5.12")]), [])
        with self.assertRaises(SystemExit):
            self.create_version([draft("0.5.13")])

    def test_refuses_when_no_version_is_being_prepared(self) -> None:
        live = {"id": "ver-0", "attributes": {"versionString": "0.1", "appVersionState": "READY_FOR_DISTRIBUTION"}}
        with patch.object(metadata, "request_json", return_value={"data": [live]}):
            with self.assertRaises(SystemExit):
                metadata.find_editable_version("token", "app-1", None)


if __name__ == "__main__":
    unittest.main()


class WriteLocalizationTests(unittest.TestCase):
    def test_skips_an_attribute_the_store_wont_take_and_keeps_the_rest(self):
        calls = []

        def fake_request(url, *, token, method="GET", payload=None):
            attributes = payload["data"]["attributes"]
            calls.append(dict(attributes))
            if "whatsNew" in attributes:
                raise RuntimeError(
                    'PATCH ' + url + ' returned 409: {"errors":[{"code":"STATE_ERROR",'
                    '"detail":"Attribute \'whatsNew\' cannot be edited at this time"}]}'
                )
            return {}

        original = metadata.request_json
        metadata.request_json = fake_request
        try:
            metadata.write_localization(
                "token", "appStoreVersionLocalizations", "en-US",
                {"description": "New", "whatsNew": "First release."},
                {"id": "loc1", "attributes": {}}, "appStoreVersion", "appStoreVersions", "v1",
            )
        finally:
            metadata.request_json = original
        self.assertEqual(calls, [{"description": "New", "whatsNew": "First release."}, {"description": "New"}])

    def test_other_errors_still_raise(self):
        def fake_request(url, *, token, method="GET", payload=None):
            raise RuntimeError("POST x returned 500: boom")

        original = metadata.request_json
        metadata.request_json = fake_request
        try:
            with self.assertRaises(RuntimeError):
                metadata.write_localization("t", "appInfoLocalizations", "ja", {"name": "Kaketa"}, None, "appInfo", "appInfos", "i1")
        finally:
            metadata.request_json = original

