require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const multer = require('multer');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);

// CORS - Configuration large pour développement
app.use(cors({
    origin: ['http://localhost:3000', 'http://localhost:3002', 'http://127.0.0.1:3000', 'http://127.0.0.1:3002'],
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
}));

app.use(express.json());

// Configuration Supabase
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;

console.log('🔧 Configuration Supabase:');
console.log('URL:', supabaseUrl);
console.log('Clé présente:', !!supabaseKey);

const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false }
});

// Configuration Multer - stockage en mémoire
const storage = multer.memoryStorage();
const upload = multer({
    storage: storage,
    limits: {
        fileSize: 10 * 1024 * 1024 // 10MB
    }
});

// Socket.io - Configuration simple
const io = new Server(server, {
    cors: {
        origin: ['http://localhost:3000', 'http://localhost:3002'],
        methods: ['GET', 'POST', 'DELETE'],
        credentials: true
    }
});

// Gestion des connexions Socket.io
io.on('connection', (socket) => {
    console.log('🔌 Client WebSocket connecté:', socket.id);

    socket.on('disconnect', () => {
        console.log('❌ Client WebSocket déconnecté:', socket.id);
    });
});

// Middleware de logging
app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    next();
});

// ============ ROUTES API ============

// Route racine
app.get('/', (req, res) => {
    res.json({
        message: '🚀 Object Manager API',
        version: '1.0.0',
        status: 'online',
        timestamp: new Date().toISOString()
    });
});

// Route de santé
app.get('/health', (req, res) => {
    res.json({
        status: 'OK',
        service: 'Object Manager API',
        timestamp: new Date().toISOString()
    });
});

// GET /api/objects - Récupérer tous les objets
app.get('/api/objects', async (req, res) => {
    try {
        console.log('📋 Récupération des objets depuis Supabase...');

        const { data, error } = await supabase
            .from('objects')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) {
            console.error('❌ Erreur Supabase:', error);
            return res.status(500).json({
                error: 'Erreur base de données',
                details: error.message
            });
        }

        console.log(`✅ ${data.length} objets récupérés`);

        res.json({
            success: true,
            count: data.length,
            data: data
        });

    } catch (error) {
        console.error('🔥 Erreur serveur:', error);
        res.status(500).json({
            error: 'Erreur interne',
            details: error.message
        });
    }
});

// POST /api/objects - Créer un objet
app.post('/api/objects', upload.single('image'), async (req, res) => {
    try {
        console.log('📦 Création d\'objet...');

        const { title, description } = req.body;
        const file = req.file;

        // Validation
        if (!title || !description) {
            return res.status(400).json({
                error: 'Le titre et la description sont requis'
            });
        }

        if (!file) {
            return res.status(400).json({
                error: 'Une image est requise'
            });
        }

        // 1. Upload vers Supabase Storage
        const timestamp = Date.now();
        const fileExtension = path.extname(file.originalname);
        const fileName = `object-${timestamp}${fileExtension}`;

        console.log('📤 Upload image...');
        const { data: uploadData, error: uploadError } = await supabase.storage
            .from('objects')
            .upload(fileName, file.buffer, {
                contentType: file.mimetype,
                cacheControl: '3600'
            });

        if (uploadError) {
            console.error('❌ Erreur upload:', uploadError);
            throw uploadError;
        }

        // 2. Obtenir URL publique
        const { data: urlData } = supabase.storage
            .from('objects')
            .getPublicUrl(fileName);

        const imageUrl = urlData.publicUrl;
        console.log('✅ Image uploadée:', imageUrl);

        // 3. Sauvegarder dans PostgreSQL
        const { data: dbData, error: dbError } = await supabase
            .from('objects')
            .insert([{
                title: title.trim(),
                description: description.trim(),
                image_url: imageUrl,
                created_at: new Date().toISOString()
            }])
            .select()
            .single();

        if (dbError) {
            console.error('❌ Erreur insertion DB:', dbError);

            // Nettoyage en cas d'erreur
            await supabase.storage
                .from('objects')
                .remove([fileName]);

            throw dbError;
        }

        console.log('✅ Objet créé:', dbData.id);

        // 4. Émettre l'événement temps réel
        io.emit('object:created', dbData);
        console.log('📡 Événement envoyé aux clients');

        // 5. Réponse
        res.status(201).json({
            success: true,
            message: 'Objet créé avec succès',
            data: dbData
        });

    } catch (error) {
        console.error('🔥 Erreur création objet:', error);
        res.status(500).json({
            error: 'Erreur création objet',
            details: error.message
        });
    }
});

// GET /api/objects/:id - Obtenir un objet
app.get('/api/objects/:id', async (req, res) => {
    try {
        const { id } = req.params;
        console.log(`🔍 Recherche objet ${id}`);

        const { data, error } = await supabase
            .from('objects')
            .select('*')
            .eq('id', id)
            .single();

        if (error) {
            return res.status(404).json({ error: 'Objet non trouvé' });
        }

        res.json({
            success: true,
            data: data
        });

    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// DELETE /api/objects/:id - Supprimer un objet
app.delete('/api/objects/:id', async (req, res) => {
    try {
        const { id } = req.params;
        console.log(`🗑️ Suppression objet ${id}`);

        // 1. Récupérer l'objet pour avoir l'URL de l'image
        const { data: object, error: fetchError } = await supabase
            .from('objects')
            .select('image_url')
            .eq('id', id)
            .single();

        if (fetchError) {
            console.error('❌ Objet non trouvé:', fetchError);
            return res.status(404).json({ error: 'Objet non trouvé' });
        }

        // 2. Extraire le nom de fichier
        const imageUrl = object.image_url;
        let fileName = '';

        if (imageUrl) {
            try {
                // Extraire le nom du fichier depuis l'URL
                const urlParts = imageUrl.split('/');
                fileName = urlParts[urlParts.length - 1];
                console.log('📸 Fichier à supprimer:', fileName);
            } catch (e) {
                console.warn('⚠️ Impossible d\'extraire le nom de fichier');
            }
        }

        // 3. Supprimer l'image du storage si on a le nom
        if (fileName) {
            const { error: storageError } = await supabase.storage
                .from('objects')
                .remove([fileName]);

            if (storageError) {
                console.warn('⚠️ Erreur suppression image (on continue):', storageError.message);
            }
        }

        // 4. Supprimer de la base de données
        const { error: deleteError } = await supabase
            .from('objects')
            .delete()
            .eq('id', id);

        if (deleteError) {
            console.error('❌ Erreur suppression DB:', deleteError);
            throw deleteError;
        }

        console.log('✅ Objet supprimé');

        // 5. Émettre l'événement temps réel
        io.emit('object:deleted', { id: id });
        console.log('📡 Événement suppression envoyé');

        res.json({
            success: true,
            message: 'Objet supprimé avec succès',
            deletedId: id
        });

    } catch (error) {
        console.error('🔥 Erreur suppression:', error);
        res.status(500).json({
            error: 'Erreur lors de la suppression',
            details: error.message
        });
    }
});

// Route de test pour vérifier la connexion
app.get('/api/test', async (req, res) => {
    try {
        // Test de la base de données
        const { data, error } = await supabase
            .from('objects')
            .select('count', { count: 'exact', head: true });

        // Test du storage
        const { data: buckets, error: storageError } = await supabase
            .storage
            .listBuckets();

        res.json({
            success: true,
            database: {
                connected: !error,
                error: error?.message,
                count: data || 0
            },
            storage: {
                connected: !storageError,
                error: storageError?.message,
                buckets: buckets?.map(b => b.name) || []
            }
        });

    } catch (error) {
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// Gestion des erreurs 404
app.use('*', (req, res) => {
    res.status(404).json({
        error: 'Route non trouvée',
        path: req.originalUrl
    });
});

// Middleware d'erreur global
app.use((err, req, res, next) => {
    console.error('🔥 Erreur globale:', err);

    if (err instanceof multer.MulterError) {
        return res.status(400).json({
            error: 'Erreur upload fichier',
            details: err.message
        });
    }

    res.status(500).json({
        error: 'Erreur interne du serveur',
        details: err.message
    });
});

// Démarrer le serveur
const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
    console.log(`=========================================`);
    console.log(`🚀 Object Manager API démarrée`);
    console.log(`📍 Port: ${PORT}`);
    console.log(`🌐 URL: http://localhost:${PORT}`);
    console.log(`📡 WebSocket: ws://localhost:${PORT}`);
    console.log(`📊 Supabase: ${supabaseUrl ? '✅ Connecté' : '❌ Non connecté'}`);
    console.log(`=========================================`);
    console.log(`📋 Endpoints disponibles:`);
    console.log(`  GET  /              - Page d'accueil`);
    console.log(`  GET  /health        - Vérification santé`);
    console.log(`  GET  /api/test      - Test connexion Supabase`);
    console.log(`  GET  /api/objects   - Liste des objets`);
    console.log(`  POST /api/objects   - Créer un objet`);
    console.log(`  DELETE /api/objects/:id - Supprimer un objet`);
    console.log(`=========================================`);
});