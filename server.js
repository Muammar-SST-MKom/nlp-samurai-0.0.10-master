'use strict';
var debug = require('debug');
var express = require('express');
var path = require('path');
var favicon = require('serve-favicon');
var logger = require('morgan');
var cookieParser = require('cookie-parser');
var bodyParser = require('body-parser');
var eventSource = require("eventsource");
var morgan = require('morgan');
var SqlString = require('sqlstring');

var db = require('./database');
var nlp_engine = require('./engine');

var con_db = db.createMySqlConnection(JSON.parse(
    require('fs').readFileSync('./database.json')));

var routes = require('./routes/index');

var app = express();

app.engine('html', require('ejs').renderFile);

// view engine setup
app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'html');

// uncomment after placing your favicon in /public
//app.use(favicon(__dirname + '/public/favicon.ico'));
app.use(logger('dev'));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/', routes);

app.post('/', function (req, res) {
    let query = 'SELECT * FROM `nlp-samurai_db`.concepts_view';
    db.execMySqlQuery(con_db, query).then((dataset) => {
        var model_html = "\0", model = [];
        dataset.forEach(function (data_obj) {
            data_obj["negative"] =
                (data_obj["negative"] == 0) ? "false" : "true";
            data_obj["desc"] =
                (data_obj["desc"] == 'NULL') ? "none" : data_obj["desc"];

            model.push({
                'id': data_obj["concept_id"],
                'action': data_obj["action"],
                'entity': data_obj["entity"],
                'desc': data_obj["desc"],
                'negative': data_obj["negative"],
                'answer': Buffer.from(data_obj["answer"]).toString(),
                'url': data_obj["url"]
            });
        });

        if ((model != undefined) && (model.length > 0)) {
            res.send(JSON.stringify({ 'model': model }));
        }
    });
});

app.post('/inquiry', function (req, res) {
    let query = 'SELECT * FROM `nlp-samurai_db`.concepts_view';
    db.execMySqlQuery(con_db, query).then((dataset) => {
        var model_html = "\0", model = [];
        dataset.forEach(function (data_obj) {
            data_obj["negative"] =
                (data_obj["negative"] == 0) ? "false" : "true";
            data_obj["desc"] =
                (data_obj["desc"] == 'NULL') ? "none" : data_obj["desc"];

            model.push({
                'intent': {
                    'action': data_obj["action"], 
                    'ent': data_obj["entity"],
                    'desc': data_obj["desc"]
                },
                'response': {
                    'answer': Buffer.from(data_obj["answer"]).toString(),
                    'url': data_obj["url"]
                }, 'negative': (data_obj["negative"] == 'true') ? true : false
            });
        });

        if ((model != undefined) && (model.length > 0)) {
            nlp_engine.analyze(req.body.inquiry, model).then((results) => {
                res.send(results);    
            });
        }
    });
});

async function addMySqlIfNotExists(query_select, query_insert, fn) {
    var action_id = -1;
    await db.execMySqlQuery(con_db, query_select).then(async (values) => {
        if (values.length == 0) {
            await db.execMySqlQuery(con_db, query_insert).then(async (value_res) => {
                return fn(value_res.insertId);
            });
        } else { return fn(values[0]['id']); }
    });
}

async function deleteMySqlCountIf(query_select, query_delete) {
    var action_id = -1;
    await db.execMySqlQuery(con_db, query_select).then(async (values) => {
        if (values.length == 1) {
            await db.execMySqlQuery(con_db, query_delete);
        }
    });
}

app.post('/add', function (req, res) {

    addMySqlIfNotExists(
        SqlString.format("SELECT actions.action_id AS id FROM `nlp-samurai_db`.actions WHERE actions.action = ? LIMIT 1;", [req.body.concept.action]),
        SqlString.format("INSERT IGNORE INTO `nlp-samurai_db`.actions VALUES(NULL, ?)", [req.body.concept.action]), async function (action_id) {
            await addMySqlIfNotExists(
                SqlString.format("SELECT entities.entity_id AS id FROM `nlp-samurai_db`.entities WHERE entities.entity = ? LIMIT 1;", [req.body.concept.entity]),
                SqlString.format("INSERT IGNORE INTO `nlp-samurai_db`.entities VALUES(NULL, ?)", [req.body.concept.entity]), async function (entity_id) {
                    await addMySqlIfNotExists(
                        SqlString.format("SELECT answers.answer_id AS id FROM `nlp-samurai_db`.answers WHERE answers.answer = ? LIMIT 1;", [req.body.concept.answer]),
                        SqlString.format("INSERT IGNORE INTO `nlp-samurai_db`.answers VALUES(NULL, ?, ?)", [req.body.concept.answer, req.body.concept.url]), async function (answer_id) {
                            let concept_add_query = SqlString.format(
                                "INSERT IGNORE INTO `nlp-samurai_db`.concepts " + "VALUES(NULL, ?, ?, ?, ?, ?)",
                                [action_id, entity_id, req.body.concept.desc, (req.body.concept.negative ? '1' : '0'), answer_id]);

                            await db.execMySqlQuery(con_db, concept_add_query).then((results) => {
                                res.send({ 'concept_id': results.insertId });
                            });
                        });
                });
        });
});

app.post('/update', function (req, res) {
    let query = "SELECT * FROM `nlp-samurai_db`.concepts" +
        " WHERE concept_id = " + req.body.concept.id;
    db.execMySqlQuery(con_db, query).then(async (results) => {
        let action_update_query = SqlString.format("UPDATE `nlp-samurai_db`.actions " +
            "SET actions.action = ? WHERE actions.action_id = ?",
                [req.body.concept.action, results[0]["action_id"]]);
        let entity_update_query = SqlString.format("UPDATE `nlp-samurai_db`.entities " +
            "SET entities.entity = ? WHERE entities.entity_id = ?",
                [req.body.concept.entity, results[0]["entity_id"]]);
        let answer_update_query = SqlString.format("UPDATE `nlp-samurai_db`.answers " +
            "SET answers.answer = ?, answers.url = ? WHERE answers.answer_id = ?",
                [req.body.concept.answer, req.body.concept.url, results[0]["answer_id"]]);
        let concept_update_query = SqlString.format("UPDATE `nlp-samurai_db`.concepts " +
            "SET concepts.desc = ?, concepts.negative = ? WHERE concepts.concept_id = ?",
                [req.body.concept.desc, (req.body.concept.negative == 'true' ? '1' : '0'), req.body.concept.id]);

        await db.execMySqlQuery(con_db, action_update_query);
        await db.execMySqlQuery(con_db, entity_update_query);
        await db.execMySqlQuery(con_db, answer_update_query);
        await db.execMySqlQuery(con_db, concept_update_query);
        
    });

    res.send();
});

app.post('/remove', function (req, res) {
    let query = "SELECT * FROM `nlp-samurai_db`.concepts" +
        " WHERE concept_id = " + req.body.concept_id;
    db.execMySqlQuery(con_db, query).then(async (results) => {

        deleteMySqlCountIf(
            SqlString.format("SELECT concepts.action_id FROM `nlp-samurai_db`.concepts WHERE concepts.action_id = ? LIMIT 1;", [results[0]["action_id"]]),
            SqlString.format("DELETE FROM `nlp-samurai_db`.actions WHERE action_id = ?;", [results[0]["action_id"]]));

        deleteMySqlCountIf(
            SqlString.format("SELECT concepts.entity_id FROM `nlp-samurai_db`.concepts WHERE concepts.entity_id = ? LIMIT 1;", [results[0]["entity_id"]]),
            SqlString.format("DELETE FROM `nlp-samurai_db`.entities WHERE entity_id = ?;", [results[0]["entity_id"]]));

        deleteMySqlCountIf(
            SqlString.format("SELECT concepts.answer_id FROM `nlp-samurai_db`.concepts WHERE concepts.answer_id = ? LIMIT 1;", [results[0]["answer_id"]]),
            SqlString.format("DELETE FROM `nlp-samurai_db`.answers WHERE answer_id = ?;", [results[0]["answer_id"]]));

        let concept_delete_query = "DELETE FROM `nlp-samurai_db`.concepts" +
            " WHERE concept_id = " + req.body.concept_id;

        await db.execMySqlQuery(con_db, concept_delete_query);
    });

    res.send();
});

// catch 404 and forward to error handler
app.use(function (req, res, next) {
    var err = new Error('Not Found');
    err.status = 404;
    next(err);
});

// error handlers

// development error handler
// will print stacktrace
if (app.get('env') === 'development') {
    app.use(function (err, req, res, next) {
        res.status(err.status || 500);
        res.render('error', {
            message: err.message,
            error: err
        });
    });
}

// production error handler
// no stacktraces leaked to user
app.use(function (err, req, res, next) {
    res.status(err.status || 500);
    res.render('error', {
        message: err.message,
        error: {}
    });
});

app.set('port', process.env.PORT || 3000);

var server = app.listen(app.get('port'), function () {
    debug('Express server listening on port ' + server.address().port);
});
