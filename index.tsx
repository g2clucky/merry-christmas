import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

// --- Configuration & State ---
const CONFIG = {
    particleCount: 1500,
    dustCount: 2500,
    colors: {
        gold: 0xd4af37,
        green: 0x0f3b1e,
        red: 0x8a0303,
        cream: 0xfceea7
    }
};

const MODES = {
    TREE: 'TREE',
    SCATTER: 'SCATTER',
    FOCUS: 'FOCUS'
};

const STATE = {
    mode: MODES.TREE,
    handDetected: false,
    rotationTarget: { x: 0, y: 0 },
    focusTarget: null as any,
    meteorsEnabled: false,
    fireworksEnabled: false
};

// --- Geometries & Materials Cache ---
const geometryCache: any = {};
// const materialCache: any = {};

// --- Utilities ---
const createCandyCaneTexture = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0,0,64,64);
        ctx.fillStyle = '#ff0000';
        // Draw diagonal stripes
        for(let i=-64; i<128; i+=16) {
            ctx.beginPath();
            ctx.moveTo(i, 0);
            ctx.lineTo(i+8, 0);
            ctx.lineTo(i+8-32, 64);
            ctx.lineTo(i-32, 64);
            ctx.fill();
        }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
};

// --- Systems ---

class MeteorSystem {
    meteors: any[] = [];
    scene: THREE.Scene;
    material: THREE.LineBasicMaterial;
    geometry: THREE.BufferGeometry;

    constructor(scene: THREE.Scene) {
        this.scene = scene;
        this.material = new THREE.LineBasicMaterial({
            vertexColors: true, // Key for gradient tail
            blending: THREE.AdditiveBlending, // Key for glowing overlap
            transparent: true,
            opacity: 0.8
        });
        this.geometry = new THREE.BufferGeometry();
        const positions = new Float32Array(6); 
        this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        
        // Setup Vertex Colors: Tail (Black/Invisible) -> Head (White)
        // With AdditiveBlending, Black = Transparent
        const colors = new Float32Array([
            0, 0, 0, // Tail Color
            1, 1, 1  // Head Color
        ]);
        this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    spawn() {
        const x = (Math.random() - 0.5) * 120;
        const y = 50 + Math.random() * 30;
        const z = (Math.random() - 0.5) * 80 - 20;
        
        // Much slower speed for a majestic look
        const speed = 0.4 + Math.random() * 0.4;
        
        // Longer tail to make it look like a streak
        const length = 15 + Math.random() * 10;
        
        const velocity = new THREE.Vector3((Math.random()-0.5), -1, (Math.random()-0.5)).normalize().multiplyScalar(speed);

        const line = new THREE.Line(this.geometry.clone(), this.material);
        line.position.set(x,y,z);
        
        const target = new THREE.Vector3().addVectors(line.position, velocity);
        line.lookAt(target);

        const posAttr = line.geometry.attributes.position as THREE.BufferAttribute;
        // 0: Tail, 1: Head
        // We draw the line along local Z.
        posAttr.setXYZ(0, 0, 0, -length); // Tail lags behind
        posAttr.setXYZ(1, 0, 0, 0);      // Head is at pivot
        posAttr.needsUpdate = true;

        this.scene.add(line);
        this.meteors.push({ mesh: line, velocity: velocity, life: 1.0 });
    }

    update() {
        if (STATE.meteorsEnabled && Math.random() < 0.03) {
            this.spawn();
        }

        for (let i = this.meteors.length - 1; i >= 0; i--) {
            const m = this.meteors[i];
            m.mesh.position.add(m.velocity);
            
            // Fade out
            m.life -= 0.008; // Slower fade for longer visibility
            m.mesh.material.opacity = m.life;
            m.mesh.scale.setScalar(m.life); // Shrink slightly as it dies

            if (m.life <= 0) {
                this.scene.remove(m.mesh);
                m.mesh.geometry.dispose();
                this.meteors.splice(i, 1);
            }
        }
    }
}

class FireworkSystem {
    rockets: any[] = [];
    particles: any[] = [];
    scene: THREE.Scene;
    rocketGeo: THREE.BoxGeometry;
    rocketMat: THREE.MeshBasicMaterial;
    particleMat: THREE.PointsMaterial;

    constructor(scene: THREE.Scene) {
        this.scene = scene;
        this.rocketGeo = new THREE.BoxGeometry(0.2, 0.5, 0.2);
        this.rocketMat = new THREE.MeshBasicMaterial({ color: 0xffff00 });
        
        this.particleMat = new THREE.PointsMaterial({
            size: 0.6, // Slightly larger particles
            vertexColors: true,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false
        });
    }

    spawnRocket() {
        const x = (Math.random() - 0.5) * 60;
        const z = (Math.random() - 0.5) * 60 - 10;
        
        const rocket = new THREE.Mesh(this.rocketGeo, this.rocketMat);
        rocket.position.set(x, -20, z);
        
        // Lower height: Camera Y=2, so 12-22 is roughly mid-upper screen
        const targetH = 12 + Math.random() * 10;
        
        this.scene.add(rocket);
        // Slower ascent speed
        const speed = 0.3 + Math.random() * 0.2;
        
        this.rockets.push({ 
            mesh: rocket, 
            vel: new THREE.Vector3(0, speed, 0),
            targetH: targetH,
            color: new THREE.Color().setHSL(Math.random(), 1, 0.6)
        });
    }

    explode(pos: THREE.Vector3, color: THREE.Color) {
        const type = Math.floor(Math.random() * 3); // 0: Sphere, 1: Ring, 2: Willow/Rain
        const pCount = 100 + Math.floor(Math.random() * 80);
        const positions = [];
        const colors = [];
        const velocities = [];
        
        // Base color variation
        const hsl = { h: 0, s: 0, l: 0 };
        color.getHSL(hsl);

        for(let i=0; i<pCount; i++) {
            positions.push(pos.x, pos.y, pos.z);
            
            // Glittery color variation
            const c = new THREE.Color().setHSL(hsl.h + (Math.random()-0.5)*0.15, 1.0, 0.5 + Math.random()*0.3);
            colors.push(c.r, c.g, c.b);
            
            let vx, vy, vz;
            // Explosion speed (Much slower)
            const speed = 0.1 + Math.random() * 0.15;

            if (type === 0) {
                // Sphere
                const theta = Math.random() * Math.PI * 2;
                const phi = Math.acos(2 * Math.random() - 1);
                vx = Math.sin(phi) * Math.cos(theta) * speed;
                vy = Math.sin(phi) * Math.sin(theta) * speed;
                vz = Math.cos(phi) * speed;
            } else if (type === 1) {
                // Ring (Saturn)
                const theta = Math.random() * Math.PI * 2;
                // Mostly horizontal
                vx = Math.cos(theta) * speed;
                vz = Math.sin(theta) * speed;
                vy = (Math.random() - 0.5) * 0.05; // Flattened
            } else {
                // Willow (falling streams)
                const theta = Math.random() * Math.PI * 2;
                const phi = Math.random() * Math.PI; 
                vx = Math.sin(phi) * Math.cos(theta) * speed * 0.5; // Tighter spread
                vz = Math.sin(phi) * Math.sin(theta) * speed * 0.5;
                vy = Math.cos(phi) * speed * 0.5 + 0.1; // Bias upwards initially
            }

            velocities.push({x: vx, y: vy, z: vz});
        }

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        
        const points = new THREE.Points(geo, this.particleMat);
        this.scene.add(points);
        
        this.particles.push({
            mesh: points,
            velocities: velocities,
            life: 1.0,
            type: type
        });
    }

    update() {
        if (STATE.fireworksEnabled && Math.random() < 0.015) {
            this.spawnRocket();
        }

        // Update Rockets
        for (let i = this.rockets.length - 1; i >= 0; i--) {
            const r = this.rockets[i];
            r.mesh.position.add(r.vel);
            if (r.mesh.position.y >= r.targetH) {
                this.explode(r.mesh.position, r.color);
                this.scene.remove(r.mesh);
                this.rockets.splice(i, 1);
            }
        }

        // Update Explosion Particles
        for (let i = this.particles.length - 1; i >= 0; i--) {
            const p = this.particles[i];
            const positions = p.mesh.geometry.attributes.position.array;
            
            // Slower decay for "Willow" type
            const decay = p.type === 2 ? 0.01 : 0.015;
            p.life -= decay;
            p.mesh.material.opacity = p.life;

            for(let k=0; k<p.velocities.length; k++) {
                const vel = p.velocities[k];
                
                // --- Physics: Air Resistance (Drag) ---
                // This is key for the "floaty" look. 
                // Particles start fast but slow down quickly.
                vel.x *= 0.96;
                vel.y *= 0.96;
                vel.z *= 0.96;

                // --- Physics: Gravity (Reduced for floaty effect) ---
                vel.y -= 0.003; 
                
                positions[k*3] += vel.x;
                positions[k*3+1] += vel.y;
                positions[k*3+2] += vel.z;
            }
            p.mesh.geometry.attributes.position.needsUpdate = true;

            if (p.life <= 0) {
                this.scene.remove(p.mesh);
                p.mesh.geometry.dispose();
                this.particles.splice(i, 1);
            }
        }
    }
}


// --- Audio Manager ---
class AudioManager {
    ctx: AudioContext;
    masterGain: GainNode;
    isPlaying: boolean = false;
    sequencerTimeout: any = null;
    noteIndex: number = 0;
    
    // Custom Audio Support
    customAudioElement: HTMLAudioElement | null = null;
    customSourceNode: MediaElementAudioSourceNode | null = null;
    isCustomLoaded: boolean = false;

    // "We Wish You a Merry Christmas" Melody
    // Frequencies for C Major approx
    melody = [
        { f: 261, d: 0.4 }, // C
        { f: 349, d: 0.4 }, // F
        { f: 349, d: 0.2 }, // F
        { f: 392, d: 0.2 }, // G
        { f: 349, d: 0.2 }, // F
        { f: 329, d: 0.2 }, // E
        { f: 293, d: 0.4 }, // D
        { f: 293, d: 0.4 }, // D

        { f: 293, d: 0.4 }, // D
        { f: 392, d: 0.4 }, // G
        { f: 392, d: 0.2 }, // G
        { f: 440, d: 0.2 }, // A
        { f: 392, d: 0.2 }, // G
        { f: 349, d: 0.2 }, // F
        { f: 329, d: 0.4 }, // E
        { f: 261, d: 0.4 }, // C

        { f: 261, d: 0.4 }, // C
        { f: 440, d: 0.4 }, // A
        { f: 440, d: 0.2 }, // A
        { f: 493, d: 0.2 }, // B
        { f: 440, d: 0.2 }, // A
        { f: 392, d: 0.2 }, // G
        { f: 349, d: 0.4 }, // F
        { f: 293, d: 0.4 }, // D
        { f: 261, d: 0.2 }, // C
        { f: 261, d: 0.2 }, // C
        { f: 293, d: 0.4 }, // D
        { f: 392, d: 0.4 }, // G
        { f: 329, d: 0.4 }, // E
        { f: 349, d: 0.8 }, // F
    ];

    constructor() {
        const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
        this.ctx = new AudioContext();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 0.3; // Global Volume
        this.masterGain.connect(this.ctx.destination);
    }

    resume() {
        if (this.ctx.state === 'suspended') {
            this.ctx.resume().catch(e => console.error(e));
        }
    }

    playOscillator(freq: number, type: OscillatorType, duration: number, startTimeOffset: number = 0, vol: number = 0.2) {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        
        osc.type = type;
        osc.frequency.setValueAtTime(freq, this.ctx.currentTime + startTimeOffset);
        
        // Envelope
        gain.gain.setValueAtTime(0, this.ctx.currentTime + startTimeOffset);
        gain.gain.linearRampToValueAtTime(vol, this.ctx.currentTime + startTimeOffset + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + startTimeOffset + duration);
        
        osc.connect(gain);
        gain.connect(this.masterGain);
        
        osc.start(this.ctx.currentTime + startTimeOffset);
        osc.stop(this.ctx.currentTime + startTimeOffset + duration);
    }

    playSparkle() {
        const freq = 1500 + Math.random() * 1000;
        this.playOscillator(freq, 'sine', 1.0, 0, 0.05);
    }

    playModeSound(mode: string) {
        this.resume();
        switch(mode) {
            case 'TREE':
                [523.25, 659.25, 783.99, 1046.50].forEach((freq, i) => {
                    this.playOscillator(freq, 'sine', 2.0, i * 0.15);
                });
                break;
            case 'SCATTER':
                this.playWhoosh();
                break;
            case 'FOCUS':
                this.playOscillator(880, 'sine', 1.5, 0);
                this.playOscillator(1760, 'sine', 2.0, 0.1);
                break;
        }
    }

    playUploadSound() {
        this.resume();
        this.playOscillator(440, 'triangle', 0.5, 0);
        this.playOscillator(659.25, 'triangle', 0.8, 0.15);
    }

    playWhoosh() {
        const bufferSize = this.ctx.sampleRate * 1.5;
        const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
            data[i] = Math.random() * 2 - 1;
        }

        const noise = this.ctx.createBufferSource();
        noise.buffer = buffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(800, this.ctx.currentTime);
        filter.frequency.exponentialRampToValueAtTime(100, this.ctx.currentTime + 1.2);

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.2, this.ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 1.2);

        noise.connect(filter);
        filter.connect(gain);
        gain.connect(this.masterGain);
        noise.start();
    }

    setCustomMusic(file: File) {
        this.resume();
        
        // Stop current playback
        if (this.isPlaying) {
             this.toggleMusic(); // Turns off isPlaying and stops sequencer/element
        }

        // Cleanup old element if exists
        if (this.customAudioElement) {
            this.customAudioElement.pause();
            this.customAudioElement.src = '';
            // We can't easily disconnect the MediaElementSourceNode from the graph, 
            // but the browser GC handles the detached element.
        }

        // Create new Audio Element
        this.customAudioElement = new Audio(URL.createObjectURL(file));
        this.customAudioElement.loop = true;
        
        // Connect to Web Audio Graph
        this.customSourceNode = this.ctx.createMediaElementSource(this.customAudioElement);
        this.customSourceNode.connect(this.masterGain);
        
        this.isCustomLoaded = true;
        this.isPlaying = false; // Reset play state
    }

    toggleMusic() {
        this.resume();
        this.isPlaying = !this.isPlaying;

        if (this.isCustomLoaded && this.customAudioElement) {
            // Custom Music Logic
            if (this.isPlaying) {
                this.customAudioElement.play().catch(e => console.error("Play failed", e));
            } else {
                this.customAudioElement.pause();
            }
        } else {
            // Default Sequencer Logic
            if (this.isPlaying) {
                this.noteIndex = 0;
                this.playNextNote();
            } else {
                clearTimeout(this.sequencerTimeout);
            }
        }
        return this.isPlaying;
    }

    playNextNote() {
        if (!this.isPlaying) return;

        const note = this.melody[this.noteIndex];
        // Play main note
        this.playOscillator(note.f, 'sine', note.d * 1.5, 0, 0.15);
        // Play harmony (3rd below) roughly
        this.playOscillator(note.f * 0.75, 'sine', note.d * 1.5, 0, 0.05);

        const tempoMultiplier = 800; // ms per beat
        const durationMs = note.d * tempoMultiplier;

        this.noteIndex = (this.noteIndex + 1) % this.melody.length;
        
        this.sequencerTimeout = setTimeout(() => {
            this.playNextNote();
        }, durationMs);
    }
}

// --- Application Class ---
class ChristmasApp {
    container: HTMLElement;
    particles: any[];
    photoParticles: any[];
    time: number;
    renderer!: THREE.WebGLRenderer;
    camera!: THREE.PerspectiveCamera;
    scene!: THREE.Scene;
    mainGroup!: THREE.Group;
    composer!: EffectComposer;
    dustSystem!: THREE.Points;
    handLandmarker: HandLandmarker | null = null;
    webcamRunning: boolean = false;
    lastVideoTime: number = -1;
    audioManager: AudioManager;
    
    // New Systems
    meteorSystem!: MeteorSystem;
    fireworkSystem!: FireworkSystem;
    
    // Photo distribution tracking
    photoIndex: number = 0;

    constructor() {
        this.container = document.body;
        this.particles = [];
        this.photoParticles = [];
        this.time = 0;
        this.audioManager = new AudioManager();
        
        this.initThree();
        this.initPostProcessing();
        this.initSceneContent();
        this.initMediaPipe();
        this.addListeners();
        
        this.animate = this.animate.bind(this);
        requestAnimationFrame(this.animate);
    }

    initThree() {
        // Renderer
        this.renderer = new THREE.WebGLRenderer({ antialias: true });
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.renderer.toneMapping = THREE.ReinhardToneMapping;
        this.renderer.toneMappingExposure = 2.2;
        this.container.appendChild(this.renderer.domElement);

        // Camera
        this.camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1000);
        this.camera.position.set(0, 2, 50);

        // Scene
        this.scene = new THREE.Scene();
        
        // Environment
        const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
        this.scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;

        // Lights
        const ambient = new THREE.AmbientLight(0xffffff, 0.6);
        this.scene.add(ambient);

        const pointLight = new THREE.PointLight(0xffaa00, 2, 50);
        pointLight.position.set(0, 5, 0);
        this.scene.add(pointLight);

        const spotGold = new THREE.SpotLight(CONFIG.colors.gold, 1200);
        spotGold.position.set(30, 40, 40);
        spotGold.angle = Math.PI / 6;
        spotGold.penumbra = 1;
        this.scene.add(spotGold);

        const spotBlue = new THREE.SpotLight(0x4444ff, 600);
        spotBlue.position.set(-30, 20, -30);
        spotBlue.angle = Math.PI / 6;
        this.scene.add(spotBlue);

        // Main Group for Rotation
        this.mainGroup = new THREE.Group();
        this.scene.add(this.mainGroup);
        
        // Init Systems
        this.meteorSystem = new MeteorSystem(this.scene);
        this.fireworkSystem = new FireworkSystem(this.scene);
    }

    initPostProcessing() {
        this.composer = new EffectComposer(this.renderer);
        const renderPass = new RenderPass(this.scene, this.camera);
        this.composer.addPass(renderPass);

        const bloomPass = new UnrealBloomPass(
            new THREE.Vector2(window.innerWidth, window.innerHeight),
            0.45, // strength
            0.4,  // radius
            0.7   // threshold
        );
        this.composer.addPass(bloomPass);

        const outputPass = new OutputPass();
        this.composer.addPass(outputPass);
    }

    initSceneContent() {
        // Shared Materials
        const matGold = new THREE.MeshStandardMaterial({ color: CONFIG.colors.gold, roughness: 0.3, metalness: 0.8 });
        const matGreen = new THREE.MeshStandardMaterial({ color: CONFIG.colors.green, roughness: 0.7 });
        const matRed = new THREE.MeshPhysicalMaterial({ color: CONFIG.colors.red, roughness: 0.2, metalness: 0.1, clearcoat: 1.0, clearcoatRoughness: 0.1 });
        const matCandy = new THREE.MeshStandardMaterial({ map: createCandyCaneTexture(), roughness: 0.4 });

        // Shared Geometries
        geometryCache.box = new THREE.BoxGeometry(0.8, 0.8, 0.8);
        geometryCache.sphere = new THREE.SphereGeometry(0.5, 32, 32);
        
        // Candy Cane Geometry
        const curve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(0, -1, 0),
            new THREE.Vector3(0, 1, 0),
            new THREE.Vector3(0.3, 1.5, 0),
            new THREE.Vector3(0.6, 1.3, 0)
        ]);
        geometryCache.cane = new THREE.TubeGeometry(curve, 20, 0.15, 8, false);

        // --- Generate Main Particles ---
        for (let i = 0; i < CONFIG.particleCount; i++) {
            let mesh;
            let type = Math.random();

            if (type < 0.4) {
                mesh = new THREE.Mesh(geometryCache.box, Math.random() > 0.5 ? matGold : matGreen);
            } else if (type < 0.8) {
                mesh = new THREE.Mesh(geometryCache.sphere, Math.random() > 0.5 ? matGold : matRed);
            } else {
                mesh = new THREE.Mesh(geometryCache.cane, matCandy);
            }

            // Pre-calculate tree position
            const t = i / CONFIG.particleCount;
            const angle = t * 50 * Math.PI;
            const maxRadius = 12;
            const height = 30;
            
            // Cone/Spiral Logic
            const y = height * (0.5 - t) + 2; // Offset Y slightly up
            const radius = maxRadius * t; 
            
            const treePos = new THREE.Vector3(
                Math.cos(angle) * radius,
                y,
                Math.sin(angle) * radius
            );

            // Scatter Data
            const scatterPos = new THREE.Vector3(
                (Math.random() - 0.5) * 40,
                (Math.random() - 0.5) * 40,
                (Math.random() - 0.5) * 40
            );
            // Constraint scatter to sphere shell 8-20
            scatterPos.normalize().multiplyScalar(8 + Math.random() * 12);

            const particle = {
                mesh: mesh,
                treePos: treePos,
                scatterPos: scatterPos,
                velocity: new THREE.Vector3(Math.random()-0.5, Math.random()-0.5, Math.random()-0.5).multiplyScalar(0.02),
                type: 'DECO',
                // Animation properties
                phase: Math.random() * Math.PI * 2,
                speed: 0.5 + Math.random() * 0.5
            };

            mesh.position.copy(treePos);
            mesh.rotation.set(Math.random()*Math.PI, Math.random()*Math.PI, 0);
            
            this.mainGroup.add(mesh);
            this.particles.push(particle);
        }

        // --- Dust Particles ---
        const dustGeo = new THREE.BufferGeometry();
        const dustPos = [];
        for(let i=0; i<CONFIG.dustCount; i++) {
            const x = (Math.random() - 0.5) * 60;
            const y = (Math.random() - 0.5) * 60;
            const z = (Math.random() - 0.5) * 60;
            dustPos.push(x,y,z);
        }
        dustGeo.setAttribute('position', new THREE.Float32BufferAttribute(dustPos, 3));
        const dustMat = new THREE.PointsMaterial({
            color: CONFIG.colors.cream,
            size: 0.15,
            transparent: true,
            opacity: 0.6,
            blending: THREE.AdditiveBlending
        });
        this.dustSystem = new THREE.Points(dustGeo, dustMat);
        this.scene.add(this.dustSystem);
    }

    addPhotoToScene(texture: THREE.Texture) {
        // Play success sound
        this.audioManager.playUploadSound();

        // Calculate dimensions to preserve aspect ratio
        let width = 3;
        let height = 2.25; // Default 4:3
        
        if (texture.image) {
            const img = texture.image as any;
            const aspect = img.width / img.height;
            const maxDimension = 3.5;
            
            if (aspect >= 1) {
                // Landscape
                width = maxDimension;
                height = maxDimension / aspect;
            } else {
                // Portrait
                height = maxDimension;
                width = maxDimension * aspect;
            }
        }

        // Create Photo Frame
        const frameGeo = new THREE.BoxGeometry(width, height, 0.2); 
        const frameMat = new THREE.MeshStandardMaterial({ color: CONFIG.colors.gold, roughness: 0.4 });
        
        // Photo Material
        const photoMat = new THREE.MeshBasicMaterial({ map: texture });
        
        // Multi-material mesh: 0-3 sides, 4 front, 5 back
        const materials = [frameMat, frameMat, frameMat, frameMat, photoMat, frameMat];
        const mesh = new THREE.Mesh(frameGeo, materials);

        // --- Structured Spiral Distribution Logic with Collision Avoidance ---
        
        const sizeRadius = Math.sqrt(width*width + height*height) / 2;
        const minDist = sizeRadius * 2.2; // Spacing based on size
        
        let validPosition = false;
        let attempts = 0;
        let treePos = new THREE.Vector3();
        let y = 0;

        // Try to find a spot that doesn't overlap too much
        while (!validPosition && attempts < 100) {
            // Golden Angle Spiral
            const goldenAngle = Math.PI * (3 - Math.sqrt(5));
            const i = this.photoIndex + attempts;
            
            // Vertical distribution: 
            // We want to fill the tree from bottom up, then wrap around.
            // But strict linear filling with Golden Angle naturally separates well.
            // Let's create a "virtual height" that keeps growing, then modulo it to tree height.
            
            const heightRange = 22; // 4 to 26
            const bottomOffset = 4;
            const verticalStep = 0.8; // Vertical space per photo slot
            
            const rawH = i * verticalStep;
            // Wrap height within range, but shift phase every wrap to avoid stacking
            const wrapCount = Math.floor(rawH / heightRange);
            y = bottomOffset + (rawH % heightRange);
            
            // Radius based on cone shape
            // Tree: maxRadius=12 at bottom, 0 at top(30+2)
            let r = 12 * (1 - (y - 2) / 30) + 1.5; // +1.5 offset to sit on branches

            // Add a little radius jitter based on wrap count to create depth layers
            r += (wrapCount % 3) * 0.4;

            // Angle
            const theta = i * goldenAngle;

            treePos.set(
                Math.cos(theta) * r,
                y,
                Math.sin(theta) * r
            );

            // Collision Check
            let collision = false;
            // Only check against recent photos or nearby ones to save perf? 
            // With < 100 photos, brute force is fine.
            for (const p of this.photoParticles) {
                if (p.treePos.distanceTo(treePos) < minDist) {
                    collision = true;
                    break;
                }
            }

            if (!collision) {
                validPosition = true;
                // Update global index to skip the collided slots for next time
                this.photoIndex = i + 1;
            } else {
                attempts++;
            }
        }
        
        // If we maxed out attempts, we just use the last calculated position (overlap is inevitable)
        if (!validPosition) {
             this.photoIndex++; // Just increment for next time
        }

        // Look away from center so photo faces out
        mesh.position.copy(treePos);
        mesh.lookAt(new THREE.Vector3(0, y, 0));
        // Reverse lookAt (rotate 180 deg on Y) so front faces out
        mesh.rotateY(Math.PI);

        // Store this tree position
        const finalTreePos = treePos.clone();

        const scatterPos = new THREE.Vector3(
            (Math.random() - 0.5) * 30,
            (Math.random() - 0.5) * 30,
            (Math.random() - 0.5) * 30
        );

        const particle = {
            mesh: mesh,
            treePos: finalTreePos,
            scatterPos: scatterPos,
            velocity: new THREE.Vector3(Math.random()-0.5, Math.random()-0.5, Math.random()-0.5).multiplyScalar(0.01),
            type: 'PHOTO',
            originalScale: new THREE.Vector3(1,1,1),
            phase: Math.random() * Math.PI * 2,
            speed: 0.5
        };

        this.mainGroup.add(mesh);
        this.particles.push(particle);
        this.photoParticles.push(particle);
    }

    async initMediaPipe() {
        const vision = await FilesetResolver.forVisionTasks(
            "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm"
        );
        
        this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
            baseOptions: {
                modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
                delegate: "GPU"
            },
            runningMode: "VIDEO",
            numHands: 1
        });

        // Webcam Setup
        const video = document.getElementById("webcam") as HTMLVideoElement;
        const constraints = { video: true };
        
        try {
            const stream = await navigator.mediaDevices.getUserMedia(constraints);
            video.srcObject = stream;
            video.addEventListener("loadeddata", () => {
                this.webcamRunning = true;
                // Hide Loader
                const loader = document.getElementById('loader');
                if (loader) {
                  loader.style.opacity = '0';
                  setTimeout(() => loader.style.display = 'none', 1000);
                }
            });
        } catch (err) {
            console.error("Webcam not supported:", err);
            // Hide loader anyway if webcam fails
             const loader = document.getElementById('loader');
             if(loader) loader.style.display = 'none';
        }
    }

    detectHands() {
        if (!this.webcamRunning || !this.handLandmarker) return;

        const video = document.getElementById("webcam") as HTMLVideoElement;
        if (video.currentTime !== this.lastVideoTime) {
            this.lastVideoTime = video.currentTime;
            const results = this.handLandmarker.detectForVideo(video, performance.now());

            if (results.landmarks && results.landmarks.length > 0) {
                const lm = results.landmarks[0];
                STATE.handDetected = true;

                // 1. Interaction Mapping (Palm Center #9)
                // Map 0..1 to rotation range -1..1 rad
                const x = (lm[9].x - 0.5) * 2;
                const y = (lm[9].y - 0.5) * 2;
                
                // Smoothly update target
                STATE.rotationTarget.y = -x; // Inverted for natural feeling
                STATE.rotationTarget.x = -y * 0.5;

                // 2. Gesture Logic
                // Thumb(4), Index(8), Wrist(0), Tips(12, 16, 20)
                const thumb = lm[4];
                const index = lm[8];
                const wrist = lm[0];
                const tips = [lm[12], lm[16], lm[20]]; // Middle, Ring, Pinky

                // Pinch Detection
                const pinchDist = Math.hypot(thumb.x - index.x, thumb.y - index.y);
                
                // Fist/Open logic: Average dist from tips to wrist
                let avgDist = 0;
                tips.forEach(t => {
                    avgDist += Math.hypot(t.x - wrist.x, t.y - wrist.y);
                });
                avgDist /= tips.length;

                if (pinchDist < 0.05) {
                    if (STATE.mode !== MODES.FOCUS) this.triggerMode(MODES.FOCUS);
                } else if (avgDist < 0.25) {
                    if (STATE.mode !== MODES.TREE) this.triggerMode(MODES.TREE);
                } else if (avgDist > 0.4) {
                    if (STATE.mode !== MODES.SCATTER) this.triggerMode(MODES.SCATTER);
                }

            } else {
                STATE.handDetected = false;
                STATE.rotationTarget.x = 0;
                // Keep Y rotation spinning slowly if no hand
            }
        }
    }

    triggerMode(newMode: string) {
        if (STATE.mode === newMode && newMode !== MODES.FOCUS) return;
        
        console.log(`Switching to ${newMode}`);
        STATE.mode = newMode;
        
        // Trigger Sound
        this.audioManager.playModeSound(newMode);

        if (newMode === MODES.FOCUS) {
            // Pick a random photo
            if (this.photoParticles.length > 0) {
                const idx = Math.floor(Math.random() * this.photoParticles.length);
                STATE.focusTarget = this.photoParticles[idx];
            } else {
                // Fallback if no photos
                STATE.mode = MODES.TREE;
            }
        }
    }

    addListeners() {
        // Resize
        window.addEventListener('resize', () => {
            this.camera.aspect = window.innerWidth / window.innerHeight;
            this.camera.updateProjectionMatrix();
            this.renderer.setSize(window.innerWidth, window.innerHeight);
            this.composer.setSize(window.innerWidth, window.innerHeight);
        });

        // Initialize Audio Context on first interaction
        const initAudio = () => {
            this.audioManager.resume();
            document.removeEventListener('click', initAudio);
            document.removeEventListener('keydown', initAudio);
            document.removeEventListener('touchstart', initAudio);
        };
        document.addEventListener('click', initAudio);
        document.addEventListener('keydown', initAudio);
        document.addEventListener('touchstart', initAudio);

        // Toggle UI
        window.addEventListener('keydown', (e) => {
            if (e.key.toLowerCase() === 'h') {
                const ui = document.getElementById('ui-container');
                if (ui) ui.classList.toggle('ui-hidden');
            }
        });

        // Toggle Handlers Helper
        const setupToggle = (id: string, stateKey: 'meteorsEnabled' | 'fireworksEnabled', label: string) => {
            const btn = document.getElementById(id);
            if(btn) {
                btn.addEventListener('click', () => {
                    STATE[stateKey] = !STATE[stateKey];
                    if(STATE[stateKey]) {
                        btn.classList.add('active');
                        btn.innerText = `Stop ${label}`;
                    } else {
                        btn.classList.remove('active');
                        btn.innerText = label;
                    }
                });
            }
        };

        setupToggle('btn-meteors', 'meteorsEnabled', 'Meteors');
        setupToggle('btn-fireworks', 'fireworksEnabled', 'Fireworks');

        // Music Button
        const musicBtn = document.getElementById('btn-music');
        if (musicBtn) {
            musicBtn.addEventListener('click', () => {
                const isPlaying = this.audioManager.toggleMusic();
                if (isPlaying) {
                    musicBtn.classList.add('active');
                    musicBtn.innerText = 'Stop Music';
                } else {
                    musicBtn.classList.remove('active');
                    musicBtn.innerText = 'Play Music';
                }
            });
        }

        // Music Upload
        const musicInput = document.getElementById('musicInput') as HTMLInputElement;
        if (musicInput) {
            musicInput.addEventListener('change', (e: any) => {
                if (e.target.files && e.target.files[0]) {
                     this.audioManager.setCustomMusic(e.target.files[0]);
                     // Reset button visual state
                     const btn = document.getElementById('btn-music');
                     if(btn) {
                        btn.classList.remove('active');
                        btn.innerText = 'Play Music';
                     }
                }
            });
        }

        // File Upload (Multiple)
        const input = document.getElementById('imageInput') as HTMLInputElement;
        if (input) {
            input.addEventListener('change', (f: any) => {
                // Ensure audio context is ready
                this.audioManager.resume();
                
                if (f.target.files && f.target.files.length > 0) {
                    Array.from(f.target.files).forEach((file: any) => {
                        const reader = new FileReader();
                        reader.onload = (ev: any) => {
                            new THREE.TextureLoader().load(ev.target.result, (t) => {
                                t.colorSpace = THREE.SRGBColorSpace;
                                this.addPhotoToScene(t);
                            });
                        };
                        reader.readAsDataURL(file);
                    });
                }
            });
        }

        // Brightness Slider Logic
        const brightnessSlider = document.getElementById('brightnessSlider');
        if (brightnessSlider) {
            brightnessSlider.addEventListener('input', (e: any) => {
                const val = parseFloat(e.target.value);
                this.renderer.toneMappingExposure = val;
            });
        }
    }

    animate() {
        requestAnimationFrame(this.animate);
        this.time += 0.01;

        this.detectHands();
        
        // Update new systems
        this.meteorSystem.update();
        this.fireworkSystem.update();

        // Randomly play a subtle sparkle sound
        if (Math.random() < 0.005) {
            this.audioManager.playSparkle();
        }

        // --- Update Particles ---
        const lerpSpeed = 0.05;

        this.particles.forEach(p => {
            let targetPos;
            let targetScale = new THREE.Vector3(1,1,1);
            let targetRot = null;
            
            // Animation: Floating / Breathing
            const floatY = Math.sin(this.time * p.speed + p.phase) * 0.2;
            const breathScale = 1.0 + Math.sin(this.time * 2 + p.phase) * 0.1;

            if (STATE.mode === MODES.TREE) {
                targetPos = p.treePos.clone();
                // Add floating effect in tree mode
                targetPos.y += floatY;
                
                // Reset scale with breathing
                if(p.originalScale) {
                    targetScale = p.originalScale.clone().multiplyScalar(breathScale);
                } else {
                    targetScale = new THREE.Vector3(breathScale, breathScale, breathScale);
                }
                
                // Rotation logic
                if (p.type === 'PHOTO') {
                    // Photos are pre-rotated in addPhotoToScene to look out.
                    // Just maintain that or maybe add subtle wiggle?
                    // We shouldn't rotate them wildly like decos.
                    // Because they are in mainGroup, they rotate with the tree.
                } else {
                    // Rotate meshes in place (Decos)
                    p.mesh.rotation.x += 0.01;
                    p.mesh.rotation.y += 0.01;
                }

            } else if (STATE.mode === MODES.SCATTER) {
                targetPos = p.scatterPos;
                // Chaotic rotation for scatter
                p.mesh.rotation.x += p.velocity.x * 2;
                p.mesh.rotation.y += p.velocity.y * 2;
                p.mesh.rotation.z += p.velocity.z * 2;
            } else if (STATE.mode === MODES.FOCUS) {
                if (p === STATE.focusTarget) {
                    // Target Photo moves to front
                    targetPos = new THREE.Vector3(0, 2, 25); 
                    // Add slight hover to focused item
                    targetPos.y += Math.sin(this.time * 1.5) * 0.5;
                    
                    targetScale = new THREE.Vector3(4.5, 4.5, 4.5);
                    p.mesh.lookAt(this.camera.position);
                    p.mesh.rotation.z = Math.sin(this.time * 0.5) * 0.05; // Gentle tilt
                } else {
                    // Background scatter
                    targetPos = p.scatterPos.clone().multiplyScalar(1.5); // Push further out
                }
            }

            // Apply lerp
            if (targetPos) p.mesh.position.lerp(targetPos, lerpSpeed);
            if (targetScale) p.mesh.scale.lerp(targetScale, lerpSpeed);
        });

        // --- Scene Rotation ---
        if (STATE.handDetected) {
            // Hand control
            this.mainGroup.rotation.x += (STATE.rotationTarget.x - this.mainGroup.rotation.x) * 0.1;
            this.mainGroup.rotation.y += (STATE.rotationTarget.y - this.mainGroup.rotation.y) * 0.1;
        } else {
            // Idle Auto Rotation
            this.mainGroup.rotation.y += 0.002;
            this.mainGroup.rotation.x += (0 - this.mainGroup.rotation.x) * 0.05; // Reset X
        }

        // --- Dust Animation ---
        if (this.dustSystem) {
            // Complex wave motion for dust
            this.dustSystem.rotation.y -= 0.001;
            this.dustSystem.position.y = Math.sin(this.time * 0.5) * 1;
        }

        this.composer.render();
    }
}

// Start App
new ChristmasApp();