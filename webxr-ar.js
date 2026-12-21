import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js";

(() => {
  const startButton = document.getElementById("btn-enter-ar");
  const lobbyError = document.getElementById("lobby-err");
  if (!startButton) return;

  let renderer = null;
  let session = null;
  let hitTestSource = null;
  let referenceSpace = null;
  let viewerSpace = null;
  let reticle = null;
  let scene = null;
  let camera = null;
  let targets = [];
  const opponents = new Map();
  let lastHitMatrix = null;
  let weaponModel = null;
  let muzzleFlash = null;
  let weaponGlowMaterial = null;
  let onWeaponChange = null;
  let onFireFlash = null;
  let onReloadAnimation = null;
  const weaponColors = {
    rifle: 0x38bdf8,
    scatter: 0xfbbf24,
    carbine: 0x34d399,
    arc: 0xc084fc,
  };
  const raycaster = new THREE.Raycaster();
  const center = new THREE.Vector2(0, 0);
  const clock = new THREE.Clock();

  function makeDrone() {
    const root = new THREE.Group();
    const shell = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.105, 1),
      new THREE.MeshStandardMaterial({
        color: 0x102b42,
        metalness: 0.82,
        roughness: 0.25,
        emissive: 0x06364a,
      })
    );
    root.add(shell);
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee })
    );
    root.add(core);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.17, 0.012, 8, 28),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0e7490,
        metalness: 0.6,
        roughness: 0.3,
      })
    );
    ring.rotation.x = Math.PI / 2;
    root.add(ring);
    for (let i = 0; i < 4; i++) {
      const arm = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.012, 0.018),
        new THREE.MeshStandardMaterial({
          color: 0x64748b,
          metalness: 0.7,
          roughness: 0.35,
        })
      );
      arm.rotation.y = (Math.PI / 4) * i;
      root.add(arm);
    }
    const shield = new THREE.Mesh(
      new THREE.SphereGeometry(0.205, 18, 12),
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.12,
        wireframe: true,
      })
    );
    root.add(shield);
    root.userData.parts = { ring, core, shield };
    return root;
  }

  function disposeTarget(target) {
    target.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        const materials = Array.isArray(object.material)
          ? object.material
          : [object.material];
        materials.forEach((material) => material.dispose());
      }
    });
    scene.remove(target);
  }

  function placeTarget() {
    if (!reticle?.visible || !lastHitMatrix) return;
    const drone = makeDrone();
    drone.matrix.fromArray(lastHitMatrix);
    drone.matrix.decompose(drone.position, drone.quaternion, drone.scale);
    drone.position.y += 0.22;
    drone.userData.phase = Math.random() * Math.PI * 2;
    scene.add(drone);
    targets.push(drone);
    if (targets.length > 8) disposeTarget(targets.shift());
  }

  function fireAtTarget() {
    if (!session || !camera) return;
    const activeCamera = renderer.xr.getCamera(camera);
    activeCamera.updateMatrixWorld(true);
    const origin = new THREE.Vector3();
    const direction = new THREE.Vector3();
    activeCamera.getWorldPosition(origin);
    activeCamera.getWorldDirection(direction);
    raycaster.set(origin, direction);
    const hits = raycaster.intersectObjects(targets, true);
    const projectileEnd = hits.length
      ? hits[0].point.clone()
      : origin.clone().add(direction.clone().multiplyScalar(3.5));
    const projectileGeometry = new THREE.BufferGeometry().setFromPoints([
      origin,
      projectileEnd,
    ]);
    const projectile = new THREE.Line(
      projectileGeometry,
      new THREE.LineBasicMaterial({
        color: 0x67e8f9,
        transparent: true,
        opacity: 0.95,
      })
    );
    scene.add(projectile);
    setTimeout(() => {
      scene?.remove(projectile);
      projectile.geometry.dispose();
      projectile.material.dispose();
    }, 140);
    if (!hits.length) return;
    let root = hits[0].object;
    while (root.parent && !targets.includes(root)) root = root.parent;
    if (!targets.includes(root)) return;
    const impact = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 12, 8),
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.85,
      })
    );
    impact.position.copy(hits[0].point);
    scene.add(impact);
    const targetIndex = targets.indexOf(root);
    targets.splice(targetIndex, 1);
    disposeTarget(root);
    setTimeout(() => {
      scene?.remove(impact);
      impact.geometry.dispose();
      impact.material.dispose();
    }, 180);
    window.dispatchEvent(new CustomEvent("lightwars:ar-target-hit"));
  }

  function makeOpponent(player) {
    const root = new THREE.Group();
    const teamColor =
      player.team === "ALPHA"
        ? 0x38bdf8
        : player.team === "BRAVO"
        ? 0xfb7185
        : 0xa78bfa;
    const glow = new THREE.MeshBasicMaterial({
      color: teamColor,
      transparent: true,
      opacity: 0.72,
    });
    const dark = new THREE.MeshStandardMaterial({
      color: 0x142338,
      metalness: 0.45,
      roughness: 0.42,
      emissive: teamColor,
      emissiveIntensity: 0.35,
    });
    const torso = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.19, 0.55, 4, 8),
      dark
    );
    torso.position.y = 0.82;
    root.add(torso);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), glow);
    head.position.y = 1.28;
    root.add(head);
    const left = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.055, 0.48, 8),
      dark
    );
    left.position.set(-0.25, 0.82, 0);
    left.rotation.z = -0.12;
    root.add(left);
    const right = left.clone();
    right.position.x = 0.25;
    right.rotation.z = 0.12;
    root.add(right);

    // Legs complete the full-body target silhouette.
    const legGeometry = new THREE.CylinderGeometry(0.065, 0.085, 0.58, 8);
    const leftLeg = new THREE.Mesh(legGeometry, dark);
    leftLeg.position.set(-0.14, 0.3, 0);
    root.add(leftLeg);
    const rightLeg = new THREE.Mesh(legGeometry, dark);
    rightLeg.position.set(0.14, 0.3, 0);
    root.add(rightLeg);

    // A visible smartphone held in the right hand; the server has a matching
    // independent phone hit volume, so shots to this prop also damage the player.
    const phone = new THREE.Group();
    phone.position.set(0.43, 0.96, -0.08);
    phone.rotation.z = -0.12;
    const phoneCase = new THREE.Mesh(
      new THREE.BoxGeometry(0.13, 0.22, 0.035),
      new THREE.MeshStandardMaterial({
        color: 0x020617,
        metalness: 0.55,
        roughness: 0.3,
      })
    );
    phone.add(phoneCase);
    const phoneScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.105, 0.185),
      new THREE.MeshBasicMaterial({
        color: teamColor,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
      })
    );
    phoneScreen.position.z = 0.019;
    phone.add(phoneScreen);
    const phoneGlow = new THREE.Mesh(
      new THREE.BoxGeometry(0.17, 0.26, 0.012),
      new THREE.MeshBasicMaterial({
        color: teamColor,
        transparent: true,
        opacity: 0.2,
      })
    );
    phoneGlow.position.z = -0.022;
    phone.add(phoneGlow);
    root.add(phone);

    const hitFlash = new THREE.Mesh(
      new THREE.SphereGeometry(0.48, 12, 10),
      new THREE.MeshBasicMaterial({
        color: 0xff334f,
        transparent: true,
        opacity: 0.72,
        wireframe: true,
      })
    );
    hitFlash.position.y = 0.92;
    hitFlash.visible = false;
    root.add(hitFlash);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.29, 0.012, 6, 24),
      glow
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.08;
    root.add(ring);
    const barBack = new THREE.Mesh(
      new THREE.PlaneGeometry(0.62, 0.07),
      new THREE.MeshBasicMaterial({ color: 0x0f172a, side: THREE.DoubleSide })
    );
    barBack.position.set(0, 1.58, 0);
    root.add(barBack);
    const bar = new THREE.Mesh(
      new THREE.PlaneGeometry(0.58, 0.045),
      new THREE.MeshBasicMaterial({ color: 0x34d399, side: THREE.DoubleSide })
    );
    bar.position.set(0, 1.58, 0.008);
    root.add(bar);
    const labelCanvas = document.createElement("canvas");
    labelCanvas.width = 512;
    labelCanvas.height = 96;
    const labelCtx = labelCanvas.getContext("2d");
    labelCtx.fillStyle = "rgba(3,7,18,.78)";
    labelCtx.fillRect(0, 0, 512, 96);
    labelCtx.fillStyle = "#ffffff";
    labelCtx.font = "bold 38px sans-serif";
    labelCtx.textAlign = "center";
    labelCtx.fillText(String(player.name || "RANGER").slice(0, 18), 256, 62);
    const labelTexture = new THREE.CanvasTexture(labelCanvas);
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(1.15, 0.22),
      new THREE.MeshBasicMaterial({
        map: labelTexture,
        transparent: true,
        side: THREE.DoubleSide,
      })
    );
    label.position.y = 1.82;
    root.add(label);
    root.userData = {
      bar,
      label,
      labelTexture,
      teamColor,
      playerId: player.id,
      hitFlash,
      lastHp: Number(player.hp ?? 100),
      hitAt: 0,
    };
    return root;
  }

  function removeOpponent(id) {
    const model = opponents.get(id);
    if (!model) return;
    model.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        const materials = Array.isArray(object.material)
          ? object.material
          : [object.material];
        materials.forEach((material) => {
          if (material.map) material.map.dispose();
          material.dispose();
        });
      }
    });
    scene?.remove(model);
    opponents.delete(id);
  }

  function syncOpponentModels() {
    if (!scene) return;
    const battlefield = window.LightWarsGetBattlefield?.();
    if (!battlefield) return;
    const local = battlefield.position || { x: 0, y: 0, z: 0 };
    const peers = Array.isArray(battlefield.peers) ? battlefield.peers : [];
    const activeIds = new Set(peers.map((peer) => peer.id));
    for (const id of opponents.keys())
      if (!activeIds.has(id)) removeOpponent(id);
    for (const peer of peers) {
      if (!peer?.id || !peer.position) continue;
      let model = opponents.get(peer.id);
      if (!model) {
        model = makeOpponent(peer);
        opponents.set(peer.id, model);
        scene.add(model);
      }
      const dx = Number(peer.position.x || 0) - Number(local.x || 0);
      const dy = Number(peer.position.y || 0) - Number(local.y || 0);
      const dz = Number(peer.position.z || 0) - Number(local.z || 0);
      const distance = Math.hypot(dx, dz);
      const bearing = Math.atan2(dx, -dz);
      const relativeYaw = bearing - Number(battlefield.spawnYaw || 0);
      const targetX = Math.sin(relativeYaw) * distance;
      const targetZ = -Math.cos(relativeYaw) * distance;
      model.position.x += (targetX - model.position.x) * 0.22;
      model.position.z += (targetZ - model.position.z) * 0.22;
      const isAlive = peer.alive !== false;
      const targetY = dy + (isAlive ? 0 : -0.58);
      model.position.y += (targetY - model.position.y) * 0.22;
      model.rotation.z += ((isAlive ? 0 : 1.28) - model.rotation.z) * 0.18;
      const desiredYaw =
        Number(peer.aimYaw ?? peer.spawnYaw ?? 0) -
        Number(battlefield.spawnYaw || 0);
      const yawDelta = Math.atan2(
        Math.sin(desiredYaw - model.rotation.y),
        Math.cos(desiredYaw - model.rotation.y)
      );
      model.rotation.y += yawDelta * 0.22;
      // Keep eliminated opponents visible as fallen holograms until respawn.
      model.visible = true;
      const hp = Math.max(0, Math.min(100, Number(peer.hp ?? 100)));
      if (hp < model.userData.lastHp) model.userData.hitAt = performance.now();
      model.userData.lastHp = hp;
      const hitAge = performance.now() - model.userData.hitAt;
      model.userData.hitFlash.visible = hitAge < 260 && isAlive;
      model.userData.hitFlash.material.opacity = Math.max(
        0,
        0.72 * (1 - hitAge / 260)
      );
      model.userData.bar.scale.x = hp / 100;
      model.userData.bar.position.x = -0.29 * (1 - hp / 100);
      model.userData.bar.material.color.setHex(
        hp > 50 ? 0x34d399 : hp > 25 ? 0xfbbf24 : 0xfb7185
      );
      model.userData.label.lookAt(camera?.position || new THREE.Vector3());
    }
  }

  function buildWeaponModel(gunKey = "rifle") {
    weaponModel = new THREE.Group();
    weaponModel.position.set(0.23, -0.22, -0.48);
    weaponModel.userData.basePosition = weaponModel.position.clone();
    weaponModel.userData.recoil = 0;
    weaponModel.userData.recoilVelocity = 0;
    weaponModel.userData.reload = 0;

    const dark = new THREE.MeshStandardMaterial({
      color: 0x172536,
      metalness: 0.82,
      roughness: 0.28,
    });
    const polymer = new THREE.MeshStandardMaterial({
      color: 0x080f19,
      metalness: 0.18,
      roughness: 0.72,
    });
    const trim = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      metalness: 0.78,
      roughness: 0.3,
    });
    const accentHex = weaponColors[gunKey] || weaponColors.rifle;
    const glowMaterial = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: gunKey === "arc" ? 2.4 : 0.8,
      metalness: 0.3,
      roughness: 0.22,
    });
    const addBox = (parent, size, pos, material, rot = [0, 0, 0]) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
      mesh.position.set(...pos);
      mesh.rotation.set(...rot);
      parent.add(mesh);
      return mesh;
    };
    const addCylinder = (
      parent,
      rTop,
      rBottom,
      length,
      pos,
      material,
      axis = "z",
      segments = 16
    ) => {
      const mesh = new THREE.Mesh(
        new THREE.CylinderGeometry(rTop, rBottom, length, segments),
        material
      );
      if (axis === "z") mesh.rotation.x = Math.PI / 2;
      mesh.position.set(...pos);
      parent.add(mesh);
      return mesh;
    };

    // Shared grip, trigger guard, controls and rail; each weapon has a distinct silhouette.
    if (gunKey === "scatter") {
      addBox(weaponModel, [0.22, 0.15, 0.38], [0, -0.005, 0.13], dark);
      addBox(weaponModel, [0.17, 0.1, 0.35], [0, 0.005, -0.19], polymer);
      addCylinder(weaponModel, 0.045, 0.05, 0.48, [0, 0.025, -0.52], trim);
      addCylinder(weaponModel, 0.035, 0.035, 0.47, [0.075, 0.025, -0.52], dark);
      addBox(weaponModel, [0.2, 0.13, 0.2], [0, 0.005, 0.39], polymer);
      addBox(
        weaponModel,
        [0.105, 0.22, 0.15],
        [0.02, -0.16, 0.02],
        dark,
        [0.12, 0, 0]
      );
      addBox(weaponModel, [0.18, 0.045, 0.19], [0, 0.095, -0.1], trim);
      addBox(weaponModel, [0.075, 0.075, 0.11], [0, 0.145, -0.1], polymer);
      addBox(
        weaponModel,
        [0.055, 0.12, 0.11],
        [0.12, 0.02, -0.23],
        glowMaterial
      );
    } else if (gunKey === "carbine") {
      addBox(weaponModel, [0.16, 0.095, 0.31], [0, 0, 0.02], dark);
      addBox(weaponModel, [0.13, 0.08, 0.22], [0, 0, -0.22], polymer);
      addCylinder(weaponModel, 0.024, 0.03, 0.43, [0, 0.01, -0.49], trim);
      addBox(weaponModel, [0.13, 0.07, 0.17], [0, 0, 0.27], polymer);
      addBox(
        weaponModel,
        [0.075, 0.17, 0.09],
        [0.015, -0.115, 0.04],
        dark,
        [0.16, 0, 0]
      );
      addBox(weaponModel, [0.08, 0.035, 0.15], [0, 0.07, -0.08], trim);
      addBox(weaponModel, [0.11, 0.1, 0.12], [0, 0.14, -0.09], dark);
      addBox(
        weaponModel,
        [0.035, 0.035, 0.2],
        [0.085, 0.005, -0.15],
        glowMaterial
      );
      // Compact folding stock and vented handguard.
      addBox(
        weaponModel,
        [0.045, 0.1, 0.25],
        [-0.105, -0.005, 0.23],
        trim,
        [0, 0.08, 0]
      );
      for (let i = 0; i < 4; i++)
        addBox(
          weaponModel,
          [0.012, 0.045, 0.025],
          [0.075, -0.025, -0.29 + i * 0.065],
          trim
        );
    } else if (gunKey === "arc") {
      addBox(weaponModel, [0.2, 0.13, 0.37], [0, 0.005, 0.09], dark);
      addBox(weaponModel, [0.17, 0.09, 0.31], [0, 0.015, -0.2], polymer);
      addCylinder(weaponModel, 0.052, 0.052, 0.38, [0, 0.015, -0.52], trim);
      addBox(
        weaponModel,
        [0.12, 0.23, 0.17],
        [0.02, -0.15, 0.06],
        dark,
        [0.12, 0, 0]
      );
      addBox(
        weaponModel,
        [0.12, 0.16, 0.25],
        [0.13, 0.04, -0.13],
        glowMaterial
      );
      addBox(
        weaponModel,
        [0.12, 0.16, 0.25],
        [-0.13, 0.04, -0.13],
        glowMaterial
      );
      for (let i = 0; i < 5; i++) {
        const coil = new THREE.Mesh(
          new THREE.TorusGeometry(0.064, 0.009, 8, 24),
          glowMaterial
        );
        coil.rotation.y = Math.PI / 2;
        coil.position.set(0, 0.04, -0.34 + i * 0.075);
        weaponModel.add(coil);
      }
      addBox(weaponModel, [0.12, 0.045, 0.22], [0, 0.12, -0.08], trim);
      addBox(weaponModel, [0.06, 0.08, 0.13], [0, 0.18, -0.08], dark);
    } else {
      // Blaster Rifle: full-length tactical rifle with stock, handguard, magazine and optic.
      addBox(weaponModel, [0.18, 0.11, 0.34], [0, 0, 0.08], dark);
      addBox(weaponModel, [0.15, 0.085, 0.3], [0, 0.005, -0.22], polymer);
      addCylinder(weaponModel, 0.026, 0.034, 0.5, [0, 0.015, -0.57], trim);
      addBox(weaponModel, [0.18, 0.12, 0.24], [0, 0, 0.36], polymer);
      addBox(
        weaponModel,
        [0.1, 0.22, 0.14],
        [0.02, -0.15, 0.045],
        dark,
        [0.12, 0, 0]
      );
      addBox(weaponModel, [0.09, 0.045, 0.16], [0, 0.085, -0.12], trim);
      addBox(weaponModel, [0.12, 0.13, 0.18], [0, 0.17, -0.12], dark);
      addBox(
        weaponModel,
        [0.09, 0.075, 0.012],
        [0, 0.17, -0.214],
        glowMaterial
      );
      addBox(weaponModel, [0.025, 0.04, 0.26], [0.095, 0.01, -0.24], trim);
      addBox(
        weaponModel,
        [0.035, 0.05, 0.23],
        [0.105, 0.005, -0.24],
        glowMaterial
      );
      addBox(weaponModel, [0.045, 0.04, 0.1], [0, 0.095, -0.52], dark);
      // Magazine ribs.
      for (let i = 0; i < 3; i++)
        addBox(
          weaponModel,
          [0.108, 0.012, 0.012],
          [0.02, -0.12 - i * 0.045, 0.045],
          trim
        );
    }

    // Common trigger guard, selector, charging handle, iron sights and muzzle device.
    const guard = new THREE.Mesh(
      new THREE.TorusGeometry(0.045, 0.007, 6, 18, Math.PI),
      trim
    );
    guard.position.set(0.02, -0.075, 0.015);
    guard.rotation.z = Math.PI;
    weaponModel.add(guard);
    addBox(weaponModel, [0.025, 0.035, 0.06], [-0.105, 0.025, 0.04], trim);
    addBox(weaponModel, [0.035, 0.018, 0.12], [0, 0.085, 0.19], trim);
    addBox(weaponModel, [0.028, 0.045, 0.025], [0, 0.11, 0.23], dark);
    const magazineGroup = new THREE.Group();
    const magMaterial = gunKey === "arc" ? glowMaterial : polymer;
    const magBody = new THREE.Mesh(
      new THREE.BoxGeometry(
        gunKey === "scatter" ? 0.105 : 0.09,
        gunKey === "scatter" ? 0.15 : 0.19,
        0.12
      ),
      magMaterial
    );
    magBody.position.set(0.018, -0.095, 0.02);
    magazineGroup.add(magBody);
    const magFloor = new THREE.Mesh(
      new THREE.BoxGeometry(0.098, 0.018, 0.125),
      trim
    );
    magFloor.position.set(0.018, -0.19, 0.02);
    magazineGroup.add(magFloor);
    magazineGroup.position.set(0, -0.045, 0.035);
    weaponModel.add(magazineGroup);
    weaponModel.userData.magazineGroup = magazineGroup;
    weaponModel.userData.magazineBaseY = magazineGroup.position.y;

    const muzzle = addCylinder(
      weaponModel,
      0.04,
      0.044,
      0.09,
      [0, 0.015, -0.83],
      trim
    );
    muzzle.userData.isMuzzle = true;

    muzzleFlash = new THREE.Group();
    const flashMat = new THREE.MeshBasicMaterial({
      color: gunKey === "arc" ? 0xc084fc : 0xffe6a3,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
    });
    const flashCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 10, 8),
      flashMat
    );
    const flashCone = new THREE.Mesh(
      new THREE.ConeGeometry(0.075, 0.23, 10),
      flashMat
    );
    flashCone.rotation.x = -Math.PI / 2;
    flashCone.position.z = -0.13;
    muzzleFlash.add(flashCore, flashCone);
    muzzleFlash.position.set(0, 0.015, -0.87);
    muzzleFlash.visible = false;
    weaponModel.add(muzzleFlash);
    const muzzleLight = new THREE.PointLight(
      gunKey === "arc" ? 0xc084fc : 0xffc477,
      0,
      1.8
    );
    muzzleLight.position.copy(muzzleFlash.position);
    weaponModel.add(muzzleLight);
    weaponModel.userData.muzzleLight = muzzleLight;
    weaponModel.userData.glowMaterial = glowMaterial;
    weaponModel.userData.weaponKey = gunKey;
    weaponModel.userData.magazine =
      weaponModel.children.find(
        (o) => o.geometry?.type === "BoxGeometry" && o.position.y < -0.1
      ) || null;
    return { glowMaterial };
  }

  function launchGrenade(event) {
    if (!session || !scene || !camera) return;
    const grenade = new THREE.Group();
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 12, 10),
      new THREE.MeshStandardMaterial({
        color: 0x263445,
        metalness: 0.78,
        roughness: 0.3,
      })
    );
    grenade.add(shell);
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.045, 0.009, 6, 16),
      new THREE.MeshStandardMaterial({
        color: 0xfbbf24,
        metalness: 0.45,
        emissive: 0x854d0e,
      })
    );
    band.rotation.x = Math.PI / 2;
    grenade.add(band);
    const cameraWorld = renderer.xr.getCamera(camera);
    const origin = new THREE.Vector3();
    const direction = new THREE.Vector3();
    cameraWorld.getWorldPosition(origin);
    cameraWorld.getWorldDirection(direction);
    grenade.position.copy(origin).add(direction.clone().multiplyScalar(0.28));
    scene.add(grenade);
    const start = performance.now();
    const startPos = grenade.position.clone();
    const velocity = direction
      .multiplyScalar(2.8)
      .add(new THREE.Vector3(0, 1.2, 0));
    const animateGrenade = () => {
      if (!scene || !grenade.parent) return;
      const t = (performance.now() - start) / 1000;
      grenade.position.copy(startPos).addScaledVector(velocity, t);
      grenade.position.y -= 2.8 * t * t;
      grenade.rotation.x += 0.12;
      if (t < 1.05) {
        requestAnimationFrame(animateGrenade);
        return;
      }
      const blast = new THREE.Mesh(
        new THREE.SphereGeometry(0.12, 16, 12),
        new THREE.MeshBasicMaterial({
          color: 0xffa62b,
          transparent: true,
          opacity: 0.8,
          wireframe: true,
        })
      );
      blast.position.copy(grenade.position);
      scene.add(blast);
      scene.remove(grenade);
      grenade.traverse((o) => {
        o.geometry?.dispose();
        if (o.material) o.material.dispose();
      });
      const blastAt = performance.now();
      const pulse = () => {
        if (!scene || !blast.parent) return;
        const age = (performance.now() - blastAt) / 420;
        blast.scale.setScalar(1 + age * 18);
        blast.material.opacity = Math.max(0, 0.8 * (1 - age));
        if (age < 1) requestAnimationFrame(pulse);
        else {
          scene.remove(blast);
          blast.geometry.dispose();
          blast.material.dispose();
        }
      };
      pulse();
    };
    requestAnimationFrame(animateGrenade);
  }

  function cleanup() {
    if (
      !session &&
      !renderer &&
      !document.body.classList.contains("xr-active")
    ) {
      document.getElementById("lobby").style.display = "flex";
      startButton.textContent = "JOIN & START IMMERSIVE AR";
      startButton.disabled = false;
      return;
    }
    if (onWeaponChange)
      window.removeEventListener("lightwars:weapon-change", onWeaponChange);
    if (onFireFlash) window.removeEventListener("lightwars:fire", onFireFlash);
    if (onReloadAnimation)
      window.removeEventListener("lightwars:reload", onReloadAnimation);
    window.removeEventListener("lightwars:grenade", launchGrenade);
    onWeaponChange = onFireFlash = onReloadAnimation = null;
    weaponGlowMaterial = null;
    if (renderer) {
      renderer.setAnimationLoop(null);
      renderer.dispose();
      renderer.domElement.remove();
    }
    targets.forEach(disposeTarget);
    targets = [];
    for (const id of Array.from(opponents.keys())) removeOpponent(id);
    if (weaponModel) {
      weaponModel.traverse((object) => {
        if (object.geometry) object.geometry.dispose();
        if (object.material) {
          const materials = Array.isArray(object.material)
            ? object.material
            : [object.material];
          materials.forEach((material) => material.dispose());
        }
      });
    }
    weaponModel = muzzleFlash = null;
    scene = camera = renderer = reticle = null;
    hitTestSource = referenceSpace = viewerSpace = null;
    session = null;
    lastHitMatrix = null;
    document.body.classList.remove("xr-active");
    window.dispatchEvent(new Event("lightwars:xr-end"));
    // The room WebSocket deliberately remains alive; XR lifecycle never owns it.
    // Consent-based local pose tracking may reacquire camera after XR has ended;
    // it does not restore camera/gyro gameplay.
    window.LightWarsResumeCamera?.();
    document.getElementById("lobby").style.display = "flex";
    startButton.textContent = "JOIN & START IMMERSIVE AR";
    startButton.disabled = false;
  }

  async function startAR() {
    lobbyError.textContent = "";
    // Mandatory WebXR path: no getUserMedia/canvas/gyro gameplay fallback.
    window.LightWarsPersonTracking?.stop();
    if (!navigator.xr)
      throw new Error(
        "Immersive AR is mandatory, but WebXR is unavailable in this browser. Use a supported AR-capable device and browser."
      );
    // Call requestSession directly from the click activation. Awaiting a
    // separate support probe first can consume transient user activation.
    try {
      session = await navigator.xr.requestSession("immersive-ar", {
        requiredFeatures: ["hit-test"],
        optionalFeatures: ["dom-overlay", "local-floor"],
        domOverlay: { root: document.body },
      });
    } catch (error) {
      if (error?.name === "NotSupportedError") {
        throw new Error(
          "This device or browser does not support immersive-ar. Gameplay cannot start without a supported WebXR device."
        );
      }
      throw error;
    }

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera();
    scene.add(new THREE.HemisphereLight(0xdaf5ff, 0x102033, 1.6));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    keyLight.position.set(1, 3, 2);
    scene.add(keyLight);
    scene.add(camera);
    const weapon = buildWeaponModel();
    weaponGlowMaterial = weapon.glowMaterial;
    camera.add(weaponModel);

    renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local");
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.id = "webxr-canvas";
    renderer.domElement.style.cssText =
      "position:fixed;inset:0;width:100%;height:100%;z-index:5;pointer-events:none";
    document.body.appendChild(renderer.domElement);
    document.body.classList.add("xr-active");
    window.dispatchEvent(new Event("lightwars:xr-start"));

    reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.075, 0.09, 32),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee, side: THREE.DoubleSide })
    );
    reticle.rotation.x = -Math.PI / 2;
    reticle.matrixAutoUpdate = false;
    reticle.visible = false;
    scene.add(reticle);

    await renderer.xr.setSession(session);
    referenceSpace = await session.requestReferenceSpace("local");
    viewerSpace = await session.requestReferenceSpace("viewer");
    hitTestSource = await session.requestHitTestSource({ space: viewerSpace });
    session.addEventListener("select", placeTarget);
    session.addEventListener("end", cleanup, { once: true });

    renderer.setAnimationLoop((time, frame) => {
      const dtFrame = Math.min(clock.getDelta(), 0.05);
      const elapsed = clock.elapsedTime;
      if (camera) {
        const xrCamera = renderer.xr.getCamera(camera);
        const direction = new THREE.Vector3();
        xrCamera.getWorldDirection(direction);
        window.LightWarsSetAim?.(
          Math.atan2(direction.x, -direction.z),
          Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1))
        );
      }
      if (frame && hitTestSource && referenceSpace) {
        const results = frame.getHitTestResults(hitTestSource);
        if (results.length) {
          const pose = results[0].getPose(referenceSpace);
          if (pose) {
            lastHitMatrix = pose.transform.matrix;
            reticle.visible = true;
            reticle.matrix.fromArray(lastHitMatrix);
          }
        } else {
          reticle.visible = false;
          lastHitMatrix = null;
        }
      }
      if (weaponModel) {
        const ud = weaponModel.userData;
        const dt = dtFrame;
        // Spring-damped local weapon recoil; XR camera pose is never modified.
        ud.recoilVelocity += -ud.recoil * 48 * dt;
        ud.recoilVelocity *= Math.exp(-11 * dt);
        ud.recoil += ud.recoilVelocity * dt;
        weaponModel.position.z = ud.basePosition.z + ud.recoil;
        weaponModel.rotation.x =
          -ud.recoil * 0.72 + Math.sin(elapsed * 2.1) * 0.003;
        weaponModel.rotation.y = Math.sin(elapsed * 1.4) * 0.002;
        if (ud.reload > 0) {
          ud.reload = Math.max(0, ud.reload - dt * 1.7);
          const reloadPhase = ud.reload;
          weaponModel.rotation.x -= Math.sin(reloadPhase * Math.PI) * 0.34;
          weaponModel.position.y =
            ud.basePosition.y - Math.sin(reloadPhase * Math.PI) * 0.1;
          if (ud.magazineGroup) {
            const removal = Math.max(
              0,
              Math.min(1, (reloadPhase - 0.42) / 0.38)
            );
            ud.magazineGroup.position.y = ud.magazineBaseY - removal * 0.16;
          }
        } else {
          weaponModel.position.y = ud.basePosition.y;
          if (ud.magazineGroup) ud.magazineGroup.position.y = ud.magazineBaseY;
        }
        const light = ud.muzzleLight;
        if (light) light.intensity = Math.max(0, light.intensity - dt * 42);
      }
      syncOpponentModels();
      targets.forEach((target) => {
        target.rotation.y += 0.012;
        target.position.y +=
          Math.sin(elapsed * 1.8 + target.userData.phase) * 0.0008;
        const parts = target.userData.parts;
        if (parts) {
          parts.ring.rotation.z += 0.025;
          parts.core.scale.setScalar(
            1 + Math.sin(elapsed * 4 + target.userData.phase) * 0.12
          );
        }
      });
      renderer.render(scene, camera);
    });
    onWeaponChange = (event) => {
      const gun = event.detail?.gun || "rifle";
      if (!camera || !weaponModel || weaponModel.userData.weaponKey === gun)
        return;
      const oldModel = weaponModel;
      camera.remove(oldModel);
      oldModel.traverse((object) => {
        object.geometry?.dispose();
        if (object.material)
          (Array.isArray(object.material)
            ? object.material
            : [object.material]
          ).forEach((m) => m.dispose());
      });
      const built = buildWeaponModel(gun);
      weaponGlowMaterial = built.glowMaterial;
      camera.add(weaponModel);
    };
    onFireFlash = (event) => {
      if (!weaponModel) return;
      const gun =
        event.detail?.gun || weaponModel.userData.weaponKey || "rifle";
      const recoil =
        gun === "scatter"
          ? 0.105
          : gun === "carbine"
          ? 0.035
          : gun === "arc"
          ? 0.075
          : 0.06;
      weaponModel.userData.recoilVelocity += recoil * 8;
      if (muzzleFlash) {
        muzzleFlash.visible = true;
        weaponModel.userData.muzzleLight.intensity =
          gun === "scatter" ? 4.5 : gun === "arc" ? 3.2 : 2.8;
        setTimeout(
          () => {
            if (muzzleFlash) muzzleFlash.visible = false;
          },
          gun === "scatter" ? 95 : 58
        );
      }
    };
    onReloadAnimation = () => {
      if (weaponModel) weaponModel.userData.reload = 1;
    };
    window.addEventListener("lightwars:weapon-change", onWeaponChange);
    window.addEventListener("lightwars:fire", onFireFlash);
    window.addEventListener("lightwars:reload", onReloadAnimation);
    window.addEventListener("lightwars:grenade", launchGrenade);
    startButton.textContent = "Exit Immersive AR";
    startButton.disabled = false;
    window.LightWarsConnect?.();
    document.getElementById("lobby").style.display = "none";
  }

  startButton.addEventListener("click", async () => {
    if (session) {
      await session.end();
      return;
    }
    startButton.disabled = true;
    startButton.textContent = "Starting AR…";
    try {
      await startAR();
    } catch (error) {
      lobbyError.textContent =
        error?.message || "Could not start immersive AR.";
      if (session) await session.end().catch(() => {});
      cleanup();
    }
  });

  window.addEventListener("lightwars:fire", fireAtTarget);
  window.LightWarsXR = { end: () => session?.end(), placeTarget };
})();
