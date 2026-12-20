"""Local-only release checks. Provider requests use mocks, never paid jobs."""
import asyncio
import atexit
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ["MESHFORGE_MOCK"] = "1"
os.environ["FAL_KEY"] = ""
os.environ["FAL_ADMIN_KEY"] = ""
_storage = tempfile.TemporaryDirectory(prefix="meshforge-tests-")
atexit.register(_storage.cleanup)
os.environ["MESHFORGE_DATA_DIR"] = _storage.name

import httpx
from fastapi import HTTPException, UploadFile
from fastapi.testclient import TestClient
import app
import providers


class ReleaseChecks(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app.app, base_url="http://localhost")
        app.jobs.clear()

    def tearDown(self):
        self.client.close()

    def import_sample(self):
        response = self.client.post("/api/import", files={"model_file": ("sample.glb", (providers.ASSETS_DIR / "sample.glb").read_bytes(), "model/gltf-binary")})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_static_app_and_vendor_files(self):
        for url in ["/", "/js/main.js", "/vendor/three.module.js", "/vendor/quadmesh/quadmesh.wasm"]:
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["x-content-type-options"], "nosniff")
                self.assertEqual(response.headers["cache-control"], "no-cache")

    def test_config_is_mock_and_exposes_no_provider_keys(self):
        response = self.client.get("/api/config")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["mock"])
        self.assertTrue(response.json()["models"])
        self.assertNotIn("FAL_KEY", response.text)
        self.assertNotIn("FAL_ADMIN_KEY", response.text)

    def test_cross_origin_posts_are_rejected_before_job_creation(self):
        for origin in ["https://unrelated.example", "null", "http://localhost:9999"]:
            with self.subTest(origin=origin):
                response = self.client.post("/api/jobs", headers={"Origin": origin})
                self.assertEqual(response.status_code, 403)
        self.assertFalse(app.jobs)

    def test_cross_site_fetch_is_rejected_even_without_origin(self):
        self.assertEqual(self.client.get("/api/config", headers={"Sec-Fetch-Site": "cross-site"}).status_code, 403)

    def test_same_origin_requests_are_allowed(self):
        self.assertEqual(self.client.get("/api/config", headers={"Origin": "http://localhost", "Sec-Fetch-Site": "same-origin"}).status_code, 200)

    def test_untrusted_host_is_rejected(self):
        response = self.client.get("/api/config", headers={"Host": "unrelated.example"})
        self.assertEqual(response.status_code, 400)

    def test_environment_file_is_not_served(self):
        for url in ["/.env", "/.git/config", "/api/jobs/missing/file/.env"]:
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url).status_code, 404)

    def test_import_rename_download_and_delete(self):
        job = self.import_sample()
        job_id = job["id"]
        self.assertEqual(self.client.patch(f"/api/jobs/{job_id}", json={"name": "My first model"}).json()["name"], "My first model")
        download = self.client.get(f"/api/jobs/{job_id}/file/model.glb", params={"dl": "my/model"})
        self.assertEqual(download.status_code, 200)
        self.assertTrue(download.content.startswith(b"glTF"))
        self.assertIn("my_model.glb", download.headers["content-disposition"])
        self.assertEqual(self.client.delete(f"/api/jobs/{job_id}").status_code, 200)
        self.assertEqual(self.client.get(f"/api/jobs/{job_id}").status_code, 404)

    def test_invalid_model_does_not_create_a_job(self):
        response = self.client.post("/api/import", files={"model_file": ("bad.glb", b"not a model")})
        self.assertEqual(response.status_code, 400)
        self.assertFalse(app.jobs)

    def test_upload_reads_stop_at_the_limit(self):
        upload = UploadFile(filename="large.png", file=io.BytesIO(b"x" * 100))
        with self.assertRaises(HTTPException) as caught:
            asyncio.run(app._read_upload(upload, 20, "Image"))
        self.assertEqual(caught.exception.status_code, 400)
        self.assertEqual(upload.file.tell(), 21)

    def test_job_files_cannot_escape_into_a_sibling_with_the_same_prefix(self):
        job = self.import_sample()
        sibling = app.JOBS_DIR / (job["id"] + "2")
        sibling.mkdir()
        (sibling / "private.txt").write_text("private test data")
        with self.assertRaises(HTTPException) as caught:
            app.job_file(job["id"], f"../{sibling.name}/private.txt")
        self.assertEqual(caught.exception.status_code, 404)

    def test_clips_round_trip_and_reject_bad_identifiers(self):
        saved = self.client.post("/api/clips", json={"name": "Walk", "tracks": [{"name": "hips.position", "times": [0], "values": [0, 0, 0]}]})
        self.assertEqual(saved.status_code, 200)
        cid = saved.json()["id"]
        self.assertEqual(self.client.get(f"/api/clips/{cid}").json()["name"], "Walk")
        self.assertEqual(self.client.get("/api/clips/not-a-clip").status_code, 404)
        self.assertEqual(self.client.delete(f"/api/clips/{cid}").status_code, 200)

    def test_mock_generation_finishes_without_network(self):
        with patch("app._start", side_effect=app._worker), patch("providers.time.sleep"), patch("providers.httpx.Client", side_effect=AssertionError("No provider requests in mock mode")):
            model = next(k for k, v in providers.MODELS.items() if v.get("kind", "image") == "image")
            response = self.client.post("/api/jobs", data={"model": model}, files={"image": ("input.png", b"mock image", "image/png")})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["status"], "done")
        job = response.json()
        self.assertEqual(self.client.get(f"/api/jobs/{job['id']}/file/{job['files']['glb']}").status_code, 200)

    def test_fal_catalog(self):
        import json
        cases = json.loads((Path(__file__).parent / "catalog-cases.json").read_text(encoding="utf-8"))
        for key, options, views, cost, route, expected in cases:
            with self.subTest(key=key, route=route):
                self.assertEqual(providers.estimate_cost(key, options), cost)
                self.assertEqual(providers.endpoint(key, options, views), route)
                payload = providers._build_input(key, "front", options, views)
                for name, value in expected.items():
                    self.assertEqual(payload[name], value)
                if options.get("prompt"):
                    self.assertFalse({"image_url", "image_urls"} & payload.keys())

    def test_direct_prompt_and_reference_art_are_saved(self):
        with patch("app._start", side_effect=app._worker), patch("providers.time.sleep"):
            text = self.client.post("/api/jobs", data={"model": "meshy-t3", "prompt": "ranger"}).json()
            self.assertIsNone(text["input_image"])
            self.assertEqual(text["status"], "done")
            self.assertEqual(text["est_cost_usd"], 0)
            self.assertEqual(text["options"]["prompt"], "ranger")
            for key, prompt in [("meshy-t3", "x" * 801), ("trellis-2", "bad"), ("tripo-h35", " ")]:
                response = self.client.post("/api/jobs", data={"model": key, "prompt": prompt})
                self.assertEqual(response.status_code, 400)
            job_url = "/api/jobs/" + text["id"]
            response = self.client.post(job_url + "/style", files={"style": ("art.png", b"front", "image/png")})
            self.assertEqual(response.status_code, 200)
            job = response.json()
            self.assertEqual(job["source_job"], text["id"])
            self.assertEqual(job["views"]["style"], "style.png")
            self.assertEqual(job["status"], "done")
            self.assertEqual(self.client.post(job_url + "/motion", json={"prompt": "wave", "duration": 1}).status_code, 400)

    def test_motion_file_retained_without_replacing_model(self):
        job = self.import_sample()
        url = "/api/jobs/" + job["id"]
        with patch("providers.MOCK", False), patch("providers.generate_motion") as motion:
            motion.side_effect = lambda prompt, duration, path: path.write_bytes(b"motion")
            self.assertEqual(self.client.post(url + "/motion", json={"prompt": "wave", "duration": 13}).status_code, 400)
            result = self.client.post(url + "/motion", json={"prompt": "wave", "duration": 3}).json()
            motion.assert_called_once()
        updated = self.client.get(url).json()
        self.assertEqual(updated["files"]["glb"], job["files"]["glb"])
        self.assertEqual(updated["est_cost_usd"], 0.08)
        self.assertEqual(self.client.get(url + "/file/" + result["file"]).content, b"motion")

    def test_downloads_do_not_forward_api_credentials(self):
        seen = []
        def handle(request):
            seen.append(request)
            return httpx.Response(200, content=b"glTFtest")
        with httpx.Client(transport=httpx.MockTransport(handle), headers={"Authorization": "Key audit-placeholder", "Cookie": "private=audit-placeholder"}) as client:
            target = Path(_storage.name) / "download.glb"
            providers._download(client, "https://cdn.example/model.glb", target)
            self.assertEqual(target.read_bytes(), b"glTFtest")
            self.assertEqual(client.headers["Authorization"], "Key audit-placeholder")
        self.assertNotIn("authorization", seen[0].headers)
        self.assertNotIn("cookie", seen[0].headers)

    def test_signed_uploads_do_not_forward_api_credentials(self):
        seen = []
        def handle(request):
            seen.append(request)
            if request.method == "POST":
                return httpx.Response(200, json={"upload_url": "https://storage.example/signed", "file_url": "https://cdn.example/model.glb"})
            return httpx.Response(200)
        with httpx.Client(transport=httpx.MockTransport(handle), headers={"Authorization": "Key audit-placeholder", "Cookie": "private=audit-placeholder"}) as client:
            url = providers._upload_to_fal(client, str(providers.ASSETS_DIR / "sample.glb"))
        self.assertEqual(url, "https://cdn.example/model.glb")
        self.assertEqual(seen[0].headers["authorization"], "Key audit-placeholder")
        self.assertNotIn("authorization", seen[1].headers)
        self.assertNotIn("cookie", seen[1].headers)


if __name__ == "__main__":
    unittest.main()
